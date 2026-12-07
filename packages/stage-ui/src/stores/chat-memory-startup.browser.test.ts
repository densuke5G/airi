import type { GenerationProvider } from '@proj-airi/provider-inference'

import type { MemoryConnection, MemorySnapshot } from '../services/memory/contracts'

import en from '@proj-airi/i18n/locales/en'

import { createPinia, disposePinia } from 'pinia'
import { expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-vue'
import { defineComponent, h } from 'vue'
import { createI18n } from 'vue-i18n'

import { installMemoryConnection } from '../services/memory/connection'
import { emptyMemorySnapshot } from '../services/memory/contracts'
import { useLLM } from './ai/chat-llm/llm'
import { useChatStore } from './chat'
import { useChatSessionStore } from './chat/session-store'
import { useModsServerChannelStore } from './mods/api/channel-server'
import { useConsciousnessStore } from './modules/consciousness'

// ROOT CAUSE: A first chat turn could reach memory preparation while startup was still applying its initial reset.
it.each(['ready', 'cancel', 'blocked'] as const)('waits for memory startup before the first chat request ends as %s', async (outcome) => {
  const pinia = createPinia()
  const screen = render(defineComponent({
    setup() {
      useChatStore()
      return () => h('div')
    },
  }), { global: { plugins: [pinia, createI18n({ legacy: false, locale: 'en', messages: { en } })] } })
  const chat = useChatStore(pinia)
  const sessions = useChatSessionStore(pinia)
  const consciousness = useConsciousnessStore(pinia)
  const previousProvider = consciousness.activeProvider
  const previousModel = consciousness.activeModel
  let snapshot = emptyMemorySnapshot()
  snapshot.profile.enabled = true
  snapshot.state = 'syncing'
  snapshot.reason = 'forget_pending'
  const listeners = new Set<(snapshot: MemorySnapshot) => void>()
  const command = vi.fn<MemoryConnection['command']>(async () => snapshot)
  const prepare = vi.fn<MemoryConnection['prepare']>(async (input) => {
    if (!snapshot.connected)
      throw new Error('memory.forget_pending')
    return { conversation: input.conversation }
  })
  const uninstall = installMemoryConnection({
    command,
    prepare,
    report: async () => {},
    displayed: async () => {},
    registerConversationHost: async () => async () => {},
    registerSpeechHost: async () => async () => {},
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  })
  const provider: GenerationProvider = {
    generation: model => ({ protocol: 'chat-completions', config: { model, baseURL: 'https://example.test/' } }),
  }
  const getProvider = vi.spyOn(consciousness, 'getChatProviderInstance').mockResolvedValue(provider)
  const stream = vi.spyOn(useLLM(pinia), 'stream').mockImplementation(async (_model, _provider, _context, options) => {
    await options?.onStreamEvent?.({ type: 'text-delta', text: 'Ready.' })
    await options?.onStreamEvent?.({ type: 'finish' })
  })
  await sessions.initialize()
  const sessionId = sessions.activeSessionId
  consciousness.activeProvider = 'openai'
  consciousness.activeModel = 'test-model'
  try {
    const sending = chat.send({ sessionId, messageId: 'startup-user', text: 'Are you ready?' }).then(() => 'completed', () => 'failed')
    await vi.waitFor(() => expect(command).toHaveBeenCalled())
    expect(prepare).not.toHaveBeenCalled()
    expect(stream).not.toHaveBeenCalled()
    if (outcome === 'cancel') {
      await chat.cancelTurn({ sessionId, turnId: 'startup-user' })
    }
    else {
      snapshot = { ...snapshot, connected: outcome === 'ready', state: outcome === 'ready' ? 'ready' : 'blocked', reason: outcome === 'ready' ? null : 'unauthenticated' }
      for (const listener of listeners)
        listener(snapshot)
    }
    expect(await sending).toBe(outcome === 'ready' ? 'completed' : 'failed')
    if (outcome === 'ready') {
      expect(prepare).toHaveBeenCalledOnce()
      expect(stream).toHaveBeenCalledOnce()
    }
    else {
      expect(prepare).not.toHaveBeenCalled()
      expect(stream).not.toHaveBeenCalled()
    }
  }
  finally {
    getProvider.mockRestore()
    stream.mockRestore()
    consciousness.activeProvider = previousProvider
    consciousness.activeModel = previousModel
    await sessions.deleteSession(sessionId)
    useModsServerChannelStore(pinia).dispose()
    chat.dispose()
    uninstall()
    screen.unmount()
    disposePinia(pinia)
  }
})
