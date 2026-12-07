import type { GenerationProvider } from '@proj-airi/provider-inference'

import type { MemoryConnection } from '../memory/contracts'
import type { ZenoConnection, ZenoSnapshot } from './contracts'

import en from '@proj-airi/i18n/locales/en'
import definitions from '@zeno/airi-adapter/tools'

import { streamFrom } from '@proj-airi/core-agent'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { createSyncedPiniaPlugin } from 'pinia-plugin-synced'
import { expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-vue'
import { defineComponent, h } from 'vue'
import { createI18n } from 'vue-i18n'

import { useLlmToolsStore } from '../../stores/ai/chat-llm/tools'
import { useChatStore } from '../../stores/chat'
import { useChatSessionStore } from '../../stores/chat/session-store'
import { useModsServerChannelStore } from '../../stores/mods/api/channel-server'
import { useConsciousnessStore } from '../../stores/modules/consciousness'
import { installMemoryConnection } from '../memory/connection'
import { emptyMemorySnapshot } from '../memory/contracts'
import { installZenoConnection } from './connection'
import { initializeZenoTools } from './tools'

// ROOT CAUSE:
// xsAI defaults Responses tools to strict mode, but Zeno schemas contain optional fields.
// Explicit non-strict mode preserves omitted filters and partial updates without adding null values.
it('sends Zeno tools through Responses with optional filters intact', async () => {
  const pinia = createPinia()
  const runtime = createSyncedPiniaPlugin({ leadership: 'leader-only', namespace: `zeno-tools:${crypto.randomUUID()}` })
  pinia.use(runtime.plugin)
  const screen = render(defineComponent({
    setup() {
      useChatStore()
      return () => h('div')
    },
  }), { global: { plugins: [pinia, createI18n({ legacy: false, locale: 'en', messages: { en } })] } })
  setActivePinia(pinia)
  const chat = useChatStore(pinia)
  const registry = useLlmToolsStore(pinia)
  const snapshot: ZenoSnapshot = { connected: true, paired: true, endpoint: 'http://127.0.0.1:47841', error: null, mute: null, notifications: [] }
  const tool = vi.fn<ZenoConnection['tool']>().mockResolvedValue({ data: [] })
  const uninstall = installZenoConnection({
    command: vi.fn<ZenoConnection['command']>().mockResolvedValue(snapshot),
    tool,
    authorize: vi.fn<ZenoConnection['authorize']>().mockResolvedValue(true),
    subscribe: (listener) => {
      listener(snapshot)
      return () => {}
    },
    registerSpeechHost: () => () => {},
  })
  let stop: (() => void) | undefined

  try {
    await expect.poll(() => runtime.isLeader()).toBe(true)
    stop = initializeZenoTools(runtime)
    await expect.poll(() => registry.activeTools.length).toBe(definitions.length)
    await chat.emitBeforeSendHooks('List my tasks', {
      sessionId: 'test-session',
      turnId: 'test-user-turn',
      message: { role: 'user', content: 'List my tasks' },
      contexts: {},
      composedMessage: [],
    })
    const requests: unknown[] = []
    const fetch: typeof globalThis.fetch = async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)))
      const output = requests.length === 1
        ? [{ type: 'function_call', call_id: 'list-tasks', name: 'zeno_ListTasks', arguments: '{}' }]
        : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Ready', annotations: [] }] }]
      const events = [
        ...output.map(item => ({ type: 'response.output_item.done', item })),
        { type: 'response.completed', response: { output, usage: null } },
      ]
      return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } })
    }
    const provider: GenerationProvider = {
      generation: model => ({ protocol: 'responses', webSearch: false, config: {
        model,
        baseURL: 'https://example.test/v1/',
        fetch,
      } }),
    }

    await streamFrom({ model: 'test-model', chatProvider: provider, conversation: { turns: [] }, options: { tools: registry.activeTools } })

    expect(requests).toHaveLength(2)
    for (const request of requests) {
      expect(request).toMatchObject({
        tools: definitions.map(definition => ({ name: definition.id, strict: false, parameters: definition.parameters })),
      })
    }
    expect(tool).toHaveBeenCalledExactlyOnceWith('ListTasks', {}, 'test-user-turn')
  }
  finally {
    stop?.()
    uninstall()
    useModsServerChannelStore(pinia).dispose()
    chat.dispose()
    screen.unmount()
    runtime.dispose()
    disposePinia(pinia)
  }
})

it('sends the Zeno local date of each turn and updates it across midnight and zone changes', async () => {
  const pinia = createPinia()
  const runtime = createSyncedPiniaPlugin({ leadership: 'leader-only', namespace: `zeno-clock:${crypto.randomUUID()}` })
  pinia.use(runtime.plugin)
  const screen = render(defineComponent({
    setup() {
      useChatStore()
      return () => h('div')
    },
  }), { global: { plugins: [pinia, createI18n({ legacy: false, locale: 'en', messages: { en } })] } })
  setActivePinia(pinia)
  const chat = useChatStore(pinia)
  const sessions = useChatSessionStore(pinia)
  const consciousness = useConsciousnessStore(pinia)
  const previousProvider = consciousness.activeProvider
  const previousModel = consciousness.activeModel
  const snapshot: ZenoSnapshot = {
    connected: true,
    paired: true,
    endpoint: 'http://127.0.0.1:47841',
    error: null,
    mute: null,
    notifications: [],
    planningClock: { timeZone: 'Asia/Tokyo', offsetMs: 1000 },
  }
  let publish: ((value: ZenoSnapshot) => void) | undefined
  const uninstall = installZenoConnection({
    command: vi.fn<ZenoConnection['command']>().mockResolvedValue(snapshot),
    tool: vi.fn<ZenoConnection['tool']>(),
    authorize: vi.fn<ZenoConnection['authorize']>(),
    subscribe: (listener) => {
      publish = listener
      listener(snapshot)
      return () => {
        publish = undefined
      }
    },
    registerSpeechHost: () => () => {},
  })
  const requests: string[] = []
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    requests.push(String(init?.body))
    const item = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Ready', annotations: [] }] }
    const events = [{ type: 'response.output_item.done', item }, { type: 'response.completed', response: { output: [item], usage: null } }]
    return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } })
  }
  const provider: GenerationProvider = {
    generation: model => ({ protocol: 'responses', webSearch: false, config: { model, baseURL: 'https://example.test/v1/', fetch } }),
  }
  const getProvider = vi.spyOn(consciousness, 'getChatProviderInstance').mockResolvedValue(provider)
  let stop: (() => void) | undefined
  let uninstallMemory: (() => void) | undefined

  await sessions.initialize()
  const sessionId = sessions.activeSessionId
  consciousness.activeProvider = 'openai'
  consciousness.activeModel = 'test-model'

  try {
    await expect.poll(() => runtime.isLeader()).toBe(true)
    stop = initializeZenoTools(runtime)
    await expect.poll(() => useLlmToolsStore(pinia).activeTools.length).toBe(definitions.length)
    vi.setSystemTime(new Date('2026-11-08T14:59:58.500Z'))
    await chat.send({ sessionId, text: '今日の予定を見せて' })
    expect(requests[0]).toContain('Sunday, 8 November 2026 at 23:59:59 GMT+9')

    vi.setSystemTime(new Date('2026-11-08T14:59:59.500Z'))
    await chat.send({ sessionId, text: '今日22時にご飯を取りに行く予定を登録して' })
    expect(requests[1]).toContain('Monday, 9 November 2026 at 00:00:00 GMT+9')
    expect(requests[1]).toContain('zeno_CreateEventSeries')
    expect(requests[1]).not.toContain('23:59:59 GMT+9')

    publish?.({ ...snapshot, planningClock: { timeZone: 'America/Los_Angeles', offsetMs: 1000 } })
    await chat.send({ sessionId, text: '明日のタスクは？' })
    expect(requests[2]).toContain('Sunday, 8 November 2026 at 07:00:00 GMT-8')

    // The memory adapter discards runtime context on user turns and keeps application instructions.
    const memory = emptyMemorySnapshot()
    memory.profile.enabled = true
    memory.connected = true
    memory.state = 'ready'
    const prepare = vi.fn<MemoryConnection['prepare']>(async input => ({ conversation: input.conversation }))
    uninstallMemory = installMemoryConnection({
      command: async () => memory,
      prepare,
      report: async () => {},
      displayed: async () => {},
      registerConversationHost: async () => async () => {},
      registerSpeechHost: async () => async () => {},
      subscribe: () => () => {},
    })
    await chat.send({ sessionId, text: '明日の予定を教えて' })
    const prepared = prepare.mock.calls[0][0]
    const applicationTurn = prepared.conversation.turns.find(turn => turn.type === 'system' && prepared.appInstructionIds.includes(turn.id))
    expect(JSON.stringify(applicationTurn)).toContain('context:zeno-planning-clock')
    expect(JSON.stringify(applicationTurn)).toContain('Sunday, 8 November 2026 at 07:00:00 GMT-8')

    publish?.({ ...snapshot, connected: false })
    await chat.send({ sessionId, text: 'こんにちは' })
    expect(requests[4]).not.toContain('context:zeno-planning-clock')
  }
  finally {
    vi.setSystemTime(vi.getRealSystemTime())
    getProvider.mockRestore()
    consciousness.activeProvider = previousProvider
    consciousness.activeModel = previousModel
    stop?.()
    uninstall()
    uninstallMemory?.()
    await sessions.deleteSession(sessionId)
    useModsServerChannelStore(pinia).dispose()
    chat.dispose()
    screen.unmount()
    runtime.dispose()
    disposePinia(pinia)
  }
})
