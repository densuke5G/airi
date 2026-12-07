import type { GenerationProvider } from '@proj-airi/provider-inference'

import type { MuseSyncTurnInput } from '../services/muse/contracts'

import en from '@proj-airi/i18n/locales/en'

import { createPinia, disposePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-vue'
import { defineComponent, h } from 'vue'
import { createI18n } from 'vue-i18n'

import { installMuseBridgeConnection } from '../services/muse/connection'
import { emptyMuseBridgeSnapshot, emptyMuseWindowShareState } from '../services/muse/contracts'
import { createMuseDeliveryMessage } from '../services/muse/muse-speech-host'
import { useLLM } from './ai/chat-llm/llm'
import { useChatStore } from './chat'
import { useChatSessionStore } from './chat/session-store'
import { useModsServerChannelStore } from './mods/api/channel-server'
import { useAiriCardStore } from './modules/airi-card'
import { useConsciousnessStore } from './modules/consciousness'
import { useMemoryStore } from './modules/memory'

let cleanupBridge: (() => void) | undefined

afterEach(() => {
  cleanupBridge?.()
  cleanupBridge = undefined
})

it('mirrors completed direct LLM turns asynchronously without blocking chat and ignores muse/zeno/failed turns', async () => {
  const synced: MuseSyncTurnInput[] = []
  let releaseSync: (() => void) | undefined
  const gateFirstUserSync = new Promise<void>((resolve) => {
    releaseSync = resolve
  })

  cleanupBridge = installMuseBridgeConnection({
    command: async () => emptyMuseBridgeSnapshot(),
    subscribe: () => () => undefined,
    registerSpeechHost: () => () => undefined,
    listWindows: async () => [],
    getWindowShare: async () => emptyMuseWindowShareState(),
    setWindowShare: async () => emptyMuseWindowShareState(),
    subscribeWindowShare: () => () => undefined,
    syncTurn: async (input) => {
      if (input.role === 'user' && synced.length === 0)
        await gateFirstUserSync
      synced.push(input)
      if (synced.length > 2)
        throw new Error('bridge offline')
    },
  })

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
  const cardStore = useAiriCardStore(pinia)
  const previousCardId = cardStore.activeCardId
  cardStore.activeCardId = 'card-muse-test'
  const memoryStore = useMemoryStore(pinia)
  const previousMemorySnapshot = memoryStore.snapshot

  const consciousness = useConsciousnessStore(pinia)
  const previousProvider = consciousness.activeProvider
  const previousModel = consciousness.activeModel
  consciousness.activeProvider = 'openai'
  consciousness.activeModel = 'test-model'

  const provider: GenerationProvider = {
    generation: model => ({ protocol: 'chat-completions', config: { model, baseURL: 'https://example.com/' } }),
  }

  let failNextStream = false
  vi.spyOn(consciousness, 'getChatProviderInstance').mockResolvedValue(provider)
  vi.spyOn(useLLM(pinia), 'stream').mockImplementation(async (_model, _provider, _context, options) => {
    if (failNextStream)
      throw new Error('llm stream failed')
    await options?.onStreamEvent?.({ type: 'text-delta', text: 'Direct reply from AIRI' })
    await options?.onStreamEvent?.({ type: 'finish' })
  })

  try {
    // 1. Completed direct turn must not block while bridge sync is pending.
    await chat.send({ sessionId, text: 'Hello from keyboard' })
    expect(synced).toEqual([])

    releaseSync?.()
    await vi.waitFor(() => {
      expect(synced).toHaveLength(2)
    })

    expect(synced[0]).toMatchObject({
      characterId: 'card-muse-test',
      role: 'user',
      content: 'Hello from keyboard',
    })
    expect(synced[1]).toMatchObject({
      characterId: 'card-muse-test',
      role: 'assistant',
      content: 'Direct reply from AIRI',
    })

    // 2. Appended muse_delivery / zeno_notification messages must not trigger turn sync.
    sessions.appendSessionMessage(sessionId, createMuseDeliveryMessage({
      deliveryId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      characterId: '11111111-1111-4111-8111-111111111111',
      kind: 'proactive',
      text: 'Proactive message',
      emotion: 'happy',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(synced).toHaveLength(2)

    // 3. Bound cardBindings resolve characterId before IPC, while failure never blocks chat.send.
    memoryStore.snapshot = {
      ...memoryStore.snapshot,
      profile: {
        ...memoryStore.snapshot.profile,
        cardBindings: [{ cardId: 'card-muse-test', characterId: '11111111-1111-4111-8111-111111111111' }],
      },
    }
    await chat.send({ sessionId, text: 'Second turn' })
    await vi.waitFor(() => {
      expect(synced).toHaveLength(3)
    })
    expect(synced[2]).toMatchObject({
      characterId: '11111111-1111-4111-8111-111111111111',
      role: 'user',
      content: 'Second turn',
    })

    failNextStream = true
    await expect(chat.send({ sessionId, text: 'Should fail' })).rejects.toThrow('llm stream failed')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(synced).toHaveLength(3)
  }
  finally {
    vi.restoreAllMocks()
    cardStore.activeCardId = previousCardId
    memoryStore.snapshot = previousMemorySnapshot
    consciousness.activeProvider = previousProvider
    consciousness.activeModel = previousModel
    await sessions.deleteSession(sessionId)
    useModsServerChannelStore(pinia).dispose()
    chat.dispose()
    disposePinia(pinia)
  }
})
