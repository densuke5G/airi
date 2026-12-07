import type { Conversation } from '@proj-airi/core-agent'
import type { GenerationProvider } from '@proj-airi/provider-inference'

import en from '@proj-airi/i18n/locales/en'

import { createPinia, disposePinia } from 'pinia'
import { expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-vue'
import { defineComponent, h } from 'vue'
import { createI18n } from 'vue-i18n'

import { useLLM } from './ai/chat-llm/llm'
import { useChatStore } from './chat'
import { useChatSessionStore } from './chat/session-store'
import { useModsServerChannelStore } from './mods/api/channel-server'
import { useConsciousnessStore } from './modules/consciousness'

// ROOT CAUSE:
// A shallow transcript copy retains reactive arrays from stored history.
// Unwrapping only the transcript root leaves its rounds as Vue proxies.
// Copy the complete transcript before the runtime clones it for the next request.
it.each(['next request', 'send result'] as const)('copies reactive transcript arrays for the %s', async (boundary) => {
  const pinia = createPinia()
  render(defineComponent({
    setup() {
      useChatStore()
      return () => h('div')
    },
  }), { global: { plugins: [pinia, createI18n({ legacy: false, locale: 'en', messages: { en } })] } })
  const chat = useChatStore(pinia)
  const sessions = useChatSessionStore(pinia)
  await sessions.initialize()
  const sessionId = sessions.activeSessionId
  const consciousness = useConsciousnessStore(pinia)
  const previousProvider = consciousness.activeProvider
  const previousModel = consciousness.activeModel
  consciousness.activeProvider = 'openai'
  consciousness.activeModel = 'test-model'
  const provider: GenerationProvider = {
    generation: model => ({ protocol: 'chat-completions', config: { model, baseURL: 'https://example.com/' } }),
  }
  const generated = {
    type: 'assistant',
    id: 'generated-reply',
    status: 'completed',
    rounds: [{
      id: 'round-1',
      content: [{ type: 'text', text: 'First answer' }],
      projectionIssues: [],
      toolInvocations: [],
      continuation: { protocol: 'responses', scope: 'test-scope', data: [{ type: 'reasoning', summary: [], encrypted_content: 'opaque' }] },
    }],
  } satisfies Conversation['turns'][number]
  const requests: Conversation[] = []
  vi.spyOn(consciousness, 'getChatProviderInstance').mockResolvedValue(provider)
  vi.spyOn(useLLM(pinia), 'stream').mockImplementation(async (_model, _provider, context, options) => {
    requests.push(context)
    await options?.onGeneratedTurn?.(generated)
    await options?.onStreamEvent?.({ type: 'text-delta', text: 'First answer' })
    await options?.onStreamEvent?.({ type: 'finish' })
  })

  function updateHistory() {
    sessions.setSessionMessages(sessionId, sessions.getSessionMessages(sessionId).map(message => message.role === 'assistant' && message.generationTranscript
      ? { ...message, generationTranscript: { ...message.generationTranscript } }
      : message))
  }

  try {
    const first = await chat.send({ sessionId, text: 'Hello' })
    if (boundary === 'next request')
      updateHistory()
    else
      chat.onAssistantMessage(async () => updateHistory())
    const second = await chat.send({ sessionId, text: 'Continue' })

    expect(requests).toHaveLength(2)
    expect(requests[1].turns).toContainEqual(generated)
    expect(() => structuredClone(requests[1])).not.toThrow()
    expect(() => structuredClone(first)).not.toThrow()
    expect(() => structuredClone(second)).not.toThrow()
    expect(second.messages.some(message => message.role === 'assistant')).toBe(true)
  }
  finally {
    vi.restoreAllMocks()
    consciousness.activeProvider = previousProvider
    consciousness.activeModel = previousModel
    await sessions.deleteSession(sessionId)
    useModsServerChannelStore(pinia).dispose()
    chat.dispose()
    disposePinia(pinia)
  }
})
