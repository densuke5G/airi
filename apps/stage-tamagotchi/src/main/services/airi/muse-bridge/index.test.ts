import type { EventEmitter } from 'node:events'

import type {
  MuseBridgeSnapshot,
  MuseSpeakDelivery,
  MuseSpeakResult,
  MuseWindowShareState,
  MuseWindowSourceSummary,
} from '@proj-airi/stage-ui/services/muse/contracts'
import type { Lifecycle } from 'injeca'

import { Buffer } from 'node:buffer'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  museBridgeCommand,
  museBridgeGetWindowShare,
  museBridgeListWindows,
  museBridgeRegisterHost,
  museBridgeSetWindowShare,
  museBridgeSnapshot,
  museBridgeSpeak,
  museBridgeStop,
  museBridgeSyncTurn,
  museBridgeWindowShareState,
} from '../../../../shared/eventa/muse-bridge'
import { setupMuseBridgeService } from './index'

interface RecordedFetchCall {
  url: string
  method: string
  headers: Record<string, string>
  body?: unknown
}

const VALID_CHARACTER_ID = '11111111-1111-4111-8111-111111111111'
const SECOND_CHARACTER_ID = '22222222-2222-4222-8222-222222222222'
const VALID_DELIVERY_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SECOND_DELIVERY_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const EXPIRED_DELIVERY_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

/**
 * Replaces every disk write API of `node:fs` and `node:fs/promises` with a recorder.
 * The window share code must keep the image in memory, so these recorders must stay empty.
 */
const diskWrites = vi.hoisted(() => {
  const calls: string[] = []
  const writeNames = [
    'writeFile',
    'writeFileSync',
    'appendFile',
    'appendFileSync',
    'createWriteStream',
    'mkdir',
    'mkdirSync',
    'mkdtemp',
    'mkdtempSync',
    'rename',
    'renameSync',
    'copyFile',
    'copyFileSync',
    'open',
    'openSync',
    'writeSync',
    'truncate',
    'truncateSync',
  ]

  function record<T extends Record<string, unknown>>(actual: T): T {
    const patched: Record<string, unknown> = { ...actual }
    for (const name of writeNames) {
      if (name in patched) {
        patched[name] = () => {
          calls.push(name)
          return undefined
        }
      }
    }
    return patched as T
  }

  return { calls, record }
})

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs') & { default: Record<string, unknown> }>()
  return { ...diskWrites.record({ ...actual }), default: diskWrites.record({ ...actual.default }) }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises') & { default: Record<string, unknown> }>()
  return { ...diskWrites.record({ ...actual }), default: diskWrites.record({ ...actual.default }) }
})

const boundary = vi.hoisted(() => ({
  getSources: vi.fn<(options: unknown) => Promise<unknown[]>>(async () => []),
  handlers: new Map<unknown, (input: unknown) => Promise<unknown>>(),
  emitted: [] as Array<{ event: unknown, body: unknown }>,
  records: new Map<string, unknown>(),
  windows: new Map<number, EventEmitter & { id: number, isDestroyed: () => boolean, webContents: EventEmitter & { isDestroyed: () => boolean } }>(),
  speak: vi.fn<(delivery: MuseSpeakDelivery) => Promise<MuseSpeakResult>>(async () => ({ outcome: 'spoken' })),
  stop: vi.fn<() => Promise<boolean>>(async () => true),
  contextsDispose: vi.fn(),
  authListener: undefined as ((state: {
    connected: boolean
    endpoint: string
    token: string
    cardBindings: Array<{ cardId: string, characterId: string }>
  }) => void) | undefined,
}))

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  const createWindow = (id: number) => Object.assign(new EventEmitter(), {
    id,
    isDestroyed: () => false,
    webContents: Object.assign(new EventEmitter(), { isDestroyed: () => false }),
  })
  return {
    app: Object.assign(new EventEmitter(), { getPath: () => 'unused-muse-bridge-dir' }),
    BrowserWindow: {
      getAllWindows: () => {
        const win = createWindow(1)
        boundary.windows.set(win.id, win)
        return [win]
      },
    },
    desktopCapturer: {
      getSources: (options: unknown) => boundary.getSources(options),
    },
    ipcMain: new EventEmitter(),
  }
})

vi.mock('@moeru/eventa/adapters/electron/main', () => ({
  createContext: () => ({
    context: {
      emit: (event: unknown, body: unknown) => {
        boundary.emitted.push({ event, body })
      },
    },
    dispose: boundary.contextsDispose,
  }),
}))

vi.mock('@moeru/eventa', async importOriginal => ({
  ...await importOriginal<typeof import('@moeru/eventa')>(),
  defineInvoke: (_context: unknown, event: unknown) => async (input: unknown) => {
    if (event === museBridgeSpeak)
      return await boundary.speak(input as MuseSpeakDelivery)
    if (event === museBridgeStop)
      return await boundary.stop()
    return undefined
  },
  defineInvokeHandler: (_context: unknown, event: unknown, handler: (input: unknown) => Promise<unknown>) => {
    boundary.handlers.set(event, handler)
    return () => boundary.handlers.delete(event)
  },
}))

vi.mock('../metrodoros/encrypted-record-store', () => ({
  EncryptedRecordStore: class {
    constructor(private directory: string) {}
    async read() { return boundary.records.get(this.directory) }
    async write(value: unknown) { boundary.records.set(this.directory, value) }
    async forget() { boundary.records.delete(this.directory) }
  },
}))

let stopService: (() => Promise<void>) | undefined

afterEach(async () => {
  await stopService?.()
  stopService = undefined
  vi.useRealTimers()
  vi.restoreAllMocks()
  boundary.handlers.clear()
  boundary.emitted.length = 0
  boundary.records.clear()
  boundary.windows.clear()
  boundary.getSources.mockReset().mockResolvedValue([])
  diskWrites.calls.length = 0
  boundary.authListener = undefined
  boundary.speak.mockReset().mockResolvedValue({ outcome: 'spoken' })
  boundary.stop.mockReset().mockResolvedValue(true)
  boundary.contextsDispose.mockReset()
})

function createSseStream(chunks: Uint8Array[], holdOpen = false): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk)
        await Promise.resolve()
      }
      if (!holdOpen)
        controller.close()
    },
  })
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i += 1)
    await Promise.resolve()
}

async function setup(fetchImpl: typeof globalThis.fetch) {
  let stopHandler: (() => Promise<void>) | undefined
  const lifecycle: Lifecycle = {
    appHooks: {
      onStart: vi.fn(),
      onStop: (handler) => {
        stopHandler = async () => {
          await handler()
        }
      },
    },
  }
  stopService = async () => {
    await stopHandler?.()
  }

  const { ipcMain } = await import('electron')
  return await setupMuseBridgeService({
    ipcMain,
    lifecycle,
    fetch: fetchImpl,
    metrodoros: {
      subscribeBridgeAuth: (listener) => {
        boundary.authListener = listener
        return () => {
          boundary.authListener = undefined
        }
      },
    },
  })
}

async function registerHostWindow(input: unknown = { active: true }) {
  const register = boundary.handlers.get(museBridgeRegisterHost)
  if (!register)
    throw new Error('Missing museBridgeRegisterHost handler')
  await register(input)
}

async function runCommand(command: unknown): Promise<MuseBridgeSnapshot> {
  const handler = boundary.handlers.get(museBridgeCommand)
  if (!handler)
    throw new Error('Missing museBridgeCommand handler')
  return await handler(command) as MuseBridgeSnapshot
}

async function syncTurn(input: unknown): Promise<void> {
  const handler = boundary.handlers.get(museBridgeSyncTurn)
  if (!handler)
    throw new Error('Missing museBridgeSyncTurn handler')
  await handler(input)
}

function normalizeHeaders(headers: HeadersInit | undefined): Record<string, string> {
  const result: Record<string, string> = {}
  if (!headers)
    return result
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      result[key.toLowerCase()] = value
    })
    return result
  }
  if (Array.isArray(headers)) {
    for (const [key, value] of headers)
      result[key.toLowerCase()] = value
    return result
  }
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined)
      result[key.toLowerCase()] = value
  }
  return result
}

describe('setupMuseBridgeService', () => {
  it('parses chunked UTF-8, CRLF, multi-line data, comments, ignores invalid/unknown SSE events, deduplicates, and acks speak deliveries', async () => {
    const calls: RecordedFetchCall[] = []
    const futureExpiry = new Date(Date.now() + 60_000).toISOString()
    const pastExpiry = new Date(Date.now() - 10_000).toISOString()
    const encoder = new TextEncoder()

    const fullPayload = JSON.stringify({
      delivery_id: VALID_DELIVERY_ID,
      user_id: '33333333-3333-4333-8333-333333333333',
      character_id: VALID_CHARACTER_ID,
      client_id: '44444444-4444-4444-8444-444444444444',
      kind: 'proactive',
      text: 'おはよう！元気？',
      emotion: 'happy',
      state: 'pending',
      outcome: null,
      expires_at: futureExpiry,
      created_at: futureExpiry,
      updated_at: futureExpiry,
    })
    const half = Math.floor(fullPayload.length / 2)
    const partA = fullPayload.slice(0, half)
    const partB = fullPayload.slice(half)

    // Split a multi-byte UTF-8 sequence across adjacent chunks inside event text.
    const greetingBytes = encoder.encode(`event: speak_delivery\r\ndata: ${partA}\r\ndata: ${partB}\r\n\r\n`)
    const ohayouOffset = new TextDecoder().decode(greetingBytes).indexOf('お')
    const splitByteIndex = encoder.encode(`event: speak_delivery\r\ndata: ${partA}\r\ndata: ${partB.slice(0, Math.max(0, ohayouOffset - (`event: speak_delivery\r\ndata: ${partA}\r\ndata: `.length)))}`).length + 1

    const chunks = [
      encoder.encode(': connected\r\n\r\n: keepalive\r'),
      encoder.encode('\n\r\nevent: capture_window_request\r\ndata: {"request_id":"1"}\r\n\r\n'),
      encoder.encode('event: speak_delivery\r\ndata: {broken-json\r\n\r\n'),
      encoder.encode(`event: speak_delivery\r\ndata: ${JSON.stringify({ delivery_id: 'not-a-uuid', text: 'bad' })}\r\n\r\n`),
      encoder.encode(`event: speak_delivery\r\ndata: ${JSON.stringify({ delivery_id: VALID_DELIVERY_ID, character_id: VALID_CHARACTER_ID, kind: 'timer', text: 'x'.repeat(201), emotion: 'happy', expires_at: futureExpiry })}\r\n\r\n`),
      greetingBytes.slice(0, splitByteIndex),
      greetingBytes.slice(splitByteIndex),
      // Duplicate delivery_id in uppercase must be ignored by bounded dedup set.
      encoder.encode(`event: speak_delivery\r\ndata: ${JSON.stringify({ delivery_id: VALID_DELIVERY_ID.toUpperCase(), character_id: VALID_CHARACTER_ID, kind: 'proactive', text: 'duplicate', emotion: 'neutral', expires_at: futureExpiry })}\r\n\r\n`),
      // Expired delivery must ack 'expired' without invoking Renderer speak.
      encoder.encode(`event: speak_delivery\r\ndata: ${JSON.stringify({ delivery_id: EXPIRED_DELIVERY_ID, character_id: VALID_CHARACTER_ID, kind: 'reminder', text: 'late', emotion: 'sad', expires_at: pastExpiry })}\r\n\r\n`),
      // Another valid event proving invalid frames earlier did not corrupt the stream.
      encoder.encode(`event: speak_delivery\r\ndata: ${JSON.stringify({ delivery_id: SECOND_DELIVERY_ID, character_id: SECOND_CHARACTER_ID, kind: 'reply', text: 'Second ok', emotion: 'think', expires_at: futureExpiry })}\r\n\r\n`),
    ]

    const fetchMock: typeof globalThis.fetch = async (input, init) => {
      const url = String(input)
      const bodyText = typeof init?.body === 'string' ? init.body : undefined
      calls.push({
        url,
        method: init?.method ?? 'GET',
        headers: normalizeHeaders(init?.headers),
        body: bodyText ? JSON.parse(bodyText) : undefined,
      })
      if (url.endsWith('/v1/bridge/stream')) {
        return new Response(createSseStream(chunks, true), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }

    await setup(fetchMock)
    await registerHostWindow()
    const snapshot = await runCommand({ kind: 'connect', endpoint: 'https://muse.example.com', token: 'secret-bridge-token' })
    expect(snapshot.endpoint).toBe('https://muse.example.com')

    await vi.waitFor(() => {
      const ackCalls = calls.filter(call => call.url.includes('/deliveries/'))
      expect(ackCalls).toHaveLength(3)
    })

    expect(boundary.speak).toHaveBeenCalledTimes(2)
    expect(boundary.speak).toHaveBeenNthCalledWith(1, {
      deliveryId: VALID_DELIVERY_ID,
      characterId: VALID_CHARACTER_ID,
      kind: 'proactive',
      text: 'おはよう！元気？',
      emotion: 'happy',
      expiresAt: futureExpiry,
    })
    expect(boundary.speak).toHaveBeenNthCalledWith(2, {
      deliveryId: SECOND_DELIVERY_ID,
      characterId: SECOND_CHARACTER_ID,
      kind: 'reply',
      text: 'Second ok',
      emotion: 'think',
      expiresAt: futureExpiry,
    })

    const ackCalls = calls.filter(call => call.url.includes('/deliveries/'))
    expect(ackCalls.map(c => ({ url: c.url, body: c.body }))).toEqual([
      { url: `https://muse.example.com/v1/bridge/deliveries/${VALID_DELIVERY_ID}/ack`, body: { outcome: 'spoken' } },
      { url: `https://muse.example.com/v1/bridge/deliveries/${EXPIRED_DELIVERY_ID}/ack`, body: { outcome: 'expired' } },
      { url: `https://muse.example.com/v1/bridge/deliveries/${SECOND_DELIVERY_ID}/ack`, body: { outcome: 'spoken' } },
    ])

    const streamCall = calls.find(c => c.url.endsWith('/v1/bridge/stream'))
    expect(streamCall?.headers.authorization).toBe('Bearer secret-bridge-token')
    expect(streamCall?.headers.accept).toBe('text/event-stream')

    // Snapshot and emitted events never leak tokens.
    expect(boundary.emitted.some(entry => entry.event === museBridgeSnapshot)).toBe(true)
    expect(JSON.stringify(boundary.emitted)).not.toContain('secret-bridge-token')
    const current = await runCommand({ kind: 'snapshot' })
    expect(JSON.stringify(current)).not.toContain('secret-bridge-token')
  })

  it('reconnects with exponential backoff capped at 30 seconds', async () => {
    vi.useFakeTimers()
    const streamTimes: number[] = []

    const fetchMock: typeof globalThis.fetch = async (input) => {
      const url = String(input)
      if (url.endsWith('/v1/bridge/stream')) {
        streamTimes.push(Date.now())
        return new Response('unavailable', { status: 503 })
      }
      return new Response('{}', { status: 200 })
    }

    await setup(fetchMock)
    await runCommand({ kind: 'connect', endpoint: 'https://muse.example.com', token: 'token-123' })
    await flushMicrotasks()
    expect(streamTimes).toHaveLength(1)

    const expectedDelays = [1000, 2000, 4000, 8000, 16000, 30000, 30000]
    for (let index = 0; index < expectedDelays.length; index += 1) {
      const delay = expectedDelays[index]
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(streamTimes).toHaveLength(index + 1)
      await vi.advanceTimersByTimeAsync(1)
      await flushMicrotasks()
    }
    expect(streamTimes).toHaveLength(8)

    const deltas = streamTimes.slice(1).map((time, index) => time - streamTimes[index])
    expect(deltas).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000])
  })

  it('links to Metrodoros auth, enforces strict host-state/turn payloads, resolves card bindings, and stops playback on mute', async () => {
    const calls: RecordedFetchCall[] = []
    let turnAttempt = 0

    const fetchMock: typeof globalThis.fetch = async (input, init) => {
      const url = String(input)
      const bodyText = typeof init?.body === 'string' ? init.body : undefined
      calls.push({
        url,
        method: init?.method ?? 'GET',
        headers: normalizeHeaders(init?.headers),
        body: bodyText ? JSON.parse(bodyText) : undefined,
      })
      if (url.endsWith('/v1/bridge/stream')) {
        return new Response(createSseStream([new TextEncoder().encode(': connected\n\n')], true), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        })
      }
      if (url.endsWith('/v1/bridge/turns')) {
        turnAttempt += 1
        if (turnAttempt === 1)
          return new Response('temporary', { status: 503 })
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }

    await setup(fetchMock)
    await registerHostWindow()

    expect(boundary.authListener).toBeTypeOf('function')
    boundary.authListener?.({
      connected: true,
      endpoint: 'https://cloud.metrodoros.example',
      token: 'metro-secret-token',
      cardBindings: [{ cardId: 'card-airi-1', characterId: VALID_CHARACTER_ID }],
    })

    await vi.waitFor(() => {
      const hostCalls = calls.filter(c => c.url.endsWith('/v1/bridge/host-state'))
      expect(hostCalls.length).toBeGreaterThanOrEqual(1)
    })

    await runCommand({
      kind: 'set-speech-state',
      speechState: 'idle',
      activeCharacterId: 'card-airi-1',
    })
    await runCommand({ kind: 'set-meeting-mute', enabled: true })
    expect(boundary.stop).toHaveBeenCalledTimes(1)

    await vi.waitFor(() => {
      const hostCalls = calls.filter(c => c.url.endsWith('/v1/bridge/host-state'))
      expect(hostCalls.at(-1)?.body).toEqual({
        online: true,
        meeting_muted: true,
        speech_state: 'idle',
        shared_window_title: null,
        active_character_id: VALID_CHARACTER_ID,
      })
    })

    // Strict keys check on host-state.
    const latestHost = calls.filter(c => c.url.endsWith('/v1/bridge/host-state')).at(-1)?.body as Record<string, unknown>
    expect(Object.keys(latestHost).sort()).toEqual([
      'active_character_id',
      'meeting_muted',
      'online',
      'shared_window_title',
      'speech_state',
    ])

    // Unbound non-UUID cardId must skip cleanly without issuing a /turns POST.
    await syncTurn({ characterId: 'unbound-card', role: 'user', content: 'hi', turnId: 'turn-0' })
    expect(calls.filter(c => c.url.endsWith('/v1/bridge/turns'))).toHaveLength(0)

    // Bound cardId resolves to UUID, strips turnId, retries once after 503, and sends exact 4 keys.
    await syncTurn({ characterId: 'card-airi-1', role: 'user', content: 'hello from desk', turnId: 'turn-1' })
    const turnCalls = calls.filter(c => c.url.endsWith('/v1/bridge/turns'))
    expect(turnCalls).toHaveLength(2)
    expect(turnCalls[1].body).toEqual({
      character_id: VALID_CHARACTER_ID,
      source: 'airi',
      role: 'user',
      content: 'hello from desk',
    })
    expect('turnId' in (turnCalls[1].body as Record<string, unknown>)).toBe(false)

    // Same (role, turnId) is deduplicated.
    await syncTurn({ characterId: 'card-airi-1', role: 'user', content: 'hello from desk', turnId: 'turn-1' })
    expect(calls.filter(c => c.url.endsWith('/v1/bridge/turns'))).toHaveLength(2)

    // Metrodoros disconnect stops stream when source is metrodoros.
    boundary.authListener?.({
      connected: false,
      endpoint: 'https://cloud.metrodoros.example',
      token: 'metro-secret-token',
      cardBindings: [],
    })
    const disconnectedSnapshot = await runCommand({ kind: 'snapshot' })
    expect(disconnectedSnapshot.connected).toBe(false)
    expect(disconnectedSnapshot.endpoint).toBeNull()
  })

  it('rejects invalid endpoints on connect and disconnects cleanly', async () => {
    const fetchMock: typeof globalThis.fetch = async (input) => {
      if (String(input).endsWith('/v1/bridge/stream')) {
        return new Response(createSseStream([new TextEncoder().encode(': connected\n\n')], true), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    }

    await setup(fetchMock)

    await expect(runCommand({ kind: 'connect', endpoint: 'http://remote.example', token: 'secret' })).rejects.toThrow('muse_bridge.endpoint_invalid')
    await expect(runCommand({ kind: 'connect', endpoint: 'https://127.0.0.1:47831', token: 'secret' })).rejects.toThrow('muse_bridge.endpoint_invalid')
    await expect(runCommand({ kind: 'connect', endpoint: 'https://muse.example/sub', token: 'secret' })).rejects.toThrow('muse_bridge.endpoint_invalid')

    await runCommand({ kind: 'connect', endpoint: 'http://127.0.0.1:47831', token: 'local-token' })
    expect(boundary.records.size).toBe(1)

    const disconnected = await runCommand({ kind: 'disconnect' })
    expect(disconnected.connected).toBe(false)
    expect(disconnected.endpoint).toBeNull()
    expect(boundary.records.size).toBe(0)
  })

  it('defers saved auto-connect until host registration, validates registerHost, and resets speechState on release/crash/close', async () => {
    const calls: RecordedFetchCall[] = []
    const futureExpiry = new Date(Date.now() + 60_000).toISOString()
    const streamPayload = `event: speak_delivery\ndata: ${JSON.stringify({
      delivery_id: VALID_DELIVERY_ID,
      character_id: VALID_CHARACTER_ID,
      kind: 'proactive',
      text: 'Deferred connect worked',
      emotion: 'happy',
      expires_at: futureExpiry,
    })}\n\n`

    boundary.records.set(join('unused-muse-bridge-dir', 'muse-bridge'), {
      version: 1,
      endpoint: 'https://saved.muse.example',
      token: 'saved-secret-token',
      autoConnect: true,
    })

    const fetchMock: typeof globalThis.fetch = async (input, init) => {
      const url = String(input)
      const bodyText = typeof init?.body === 'string' ? init.body : undefined
      calls.push({
        url,
        method: init?.method ?? 'GET',
        headers: normalizeHeaders(init?.headers),
        body: bodyText ? JSON.parse(bodyText) : undefined,
      })
      if (url.endsWith('/v1/bridge/stream')) {
        return new Response(createSseStream([new TextEncoder().encode(streamPayload)], true), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        })
      }
      return new Response('{}', { status: 200 })
    }

    await setup(fetchMock)
    await flushMicrotasks()

    // Saved auto-connect must not start SSE before the Stage host registers.
    expect(calls.filter(c => c.url.endsWith('/v1/bridge/stream'))).toHaveLength(0)

    await expect(registerHostWindow(null)).rejects.toThrow('muse_bridge.command_invalid')
    await expect(registerHostWindow({})).rejects.toThrow('muse_bridge.command_invalid')
    await expect(registerHostWindow({ active: 'yes' })).rejects.toThrow('muse_bridge.command_invalid')
    await expect(registerHostWindow({ active: true, extra: 1 })).rejects.toThrow('muse_bridge.command_invalid')

    await registerHostWindow({ active: true })

    await vi.waitFor(() => {
      const acks = calls.filter(c => c.url.includes('/deliveries/'))
      expect(acks).toHaveLength(1)
    })
    expect(calls.find(c => c.url.endsWith('/v1/bridge/stream'))?.headers.authorization).toBe('Bearer saved-secret-token')
    expect(boundary.speak).toHaveBeenCalledTimes(1)
    expect(calls.find(c => c.url.includes('/deliveries/'))?.body).toEqual({ outcome: 'spoken' })

    // Active host unregister resets speechState to unknown and syncs host-state.
    await runCommand({ kind: 'set-speech-state', speechState: 'idle' })
    await registerHostWindow({ active: false })
    await vi.waitFor(() => {
      const hostCalls = calls.filter(c => c.url.endsWith('/v1/bridge/host-state'))
      expect(hostCalls.at(-1)?.body).toMatchObject({ speech_state: 'unknown' })
    })

    // Renderer crash resets active host and speechState to unknown.
    const win = boundary.windows.get(1)!
    await registerHostWindow({ active: true })
    await runCommand({ kind: 'set-speech-state', speechState: 'busy' })
    await vi.waitFor(() => {
      const hostCalls = calls.filter(c => c.url.endsWith('/v1/bridge/host-state'))
      expect(hostCalls.at(-1)?.body).toMatchObject({ speech_state: 'busy' })
    })
    win.webContents.emit('render-process-gone')
    await vi.waitFor(() => {
      const hostCalls = calls.filter(c => c.url.endsWith('/v1/bridge/host-state'))
      expect(hostCalls.at(-1)?.body).toMatchObject({ speech_state: 'unknown' })
    })

    // Window close resets active host, syncs unknown, and removes listeners.
    await registerHostWindow({ active: true })
    await runCommand({ kind: 'set-speech-state', speechState: 'idle' })
    await vi.waitFor(() => {
      const hostCalls = calls.filter(c => c.url.endsWith('/v1/bridge/host-state'))
      expect(hostCalls.at(-1)?.body).toMatchObject({ speech_state: 'idle' })
    })
    win.emit('closed')
    await vi.waitFor(() => {
      const hostCalls = calls.filter(c => c.url.endsWith('/v1/bridge/host-state'))
      expect(hostCalls.at(-1)?.body).toMatchObject({ speech_state: 'unknown' })
    })
    expect(win.listenerCount('closed')).toBe(0)
    expect(win.webContents.listenerCount('render-process-gone')).toBe(0)
  })

  it('allows explicit connect before host registration and cleans window listeners on stop', async () => {
    const calls: RecordedFetchCall[] = []
    const fetchMock: typeof globalThis.fetch = async (input) => {
      const url = String(input)
      calls.push({ url, method: 'GET', headers: {} })
      if (url.endsWith('/v1/bridge/stream'))
        return new Response(createSseStream([new TextEncoder().encode(': ok\n\n')], true), { status: 200 })
      return new Response('{}', { status: 200 })
    }

    await setup(fetchMock)
    const win = boundary.windows.get(1)!
    expect(win.listenerCount('closed')).toBe(1)
    expect(win.webContents.listenerCount('render-process-gone')).toBe(1)

    const connected = await runCommand({ kind: 'connect', endpoint: 'https://explicit.muse.example', token: 'explicit-token' })
    expect(connected.endpoint).toBe('https://explicit.muse.example')
    await vi.waitFor(() => {
      expect(calls.some(c => c.url.endsWith('/v1/bridge/stream'))).toBe(true)
    })

    await stopService!()
    stopService = undefined
    expect(win.listenerCount('closed')).toBe(0)
    expect(win.webContents.listenerCount('render-process-gone')).toBe(0)
  })

  it('rejects invalid commands with muse_bridge.command_invalid and latches Metrodoros auto-connect after disconnect', async () => {
    const calls: RecordedFetchCall[] = []
    const fetchMock: typeof globalThis.fetch = async (input, init) => {
      const url = String(input)
      const bodyText = typeof init?.body === 'string' ? init.body : undefined
      calls.push({
        url,
        method: init?.method ?? 'GET',
        headers: normalizeHeaders(init?.headers),
        body: bodyText ? JSON.parse(bodyText) : undefined,
      })
      if (url.endsWith('/v1/bridge/stream'))
        return new Response(createSseStream([new TextEncoder().encode(': connected\n\n')], true), { status: 200 })
      return new Response('{}', { status: 200 })
    }

    await setup(fetchMock)
    await registerHostWindow({ active: true })

    await expect(runCommand(null)).rejects.toThrow('muse_bridge.command_invalid')
    await expect(runCommand({ kind: 'bogus' })).rejects.toThrow('muse_bridge.command_invalid')
    await expect(runCommand({ kind: 'snapshot', extra: true })).rejects.toThrow('muse_bridge.command_invalid')
    await expect(runCommand({ kind: 'set-meeting-mute', enabled: 'yes' })).rejects.toThrow('muse_bridge.command_invalid')

    boundary.authListener?.({
      connected: true,
      endpoint: 'https://cloud.metrodoros.example',
      token: 'metro-secret-token',
      cardBindings: [{ cardId: 'card-1', characterId: VALID_CHARACTER_ID }],
    })
    await vi.waitFor(() => {
      expect(calls.filter(c => c.url.endsWith('/v1/bridge/stream'))).toHaveLength(1)
    })

    await runCommand({ kind: 'disconnect' })
    expect((await runCommand({ kind: 'snapshot' })).connected).toBe(false)

    // Repeated connected: true updates while suppressed must not reconnect, yet still update cardBindings.
    boundary.authListener?.({
      connected: true,
      endpoint: 'https://cloud.metrodoros.example',
      token: 'metro-secret-token',
      cardBindings: [{ cardId: 'card-2', characterId: SECOND_CHARACTER_ID }],
    })
    await flushMicrotasks()
    expect(calls.filter(c => c.url.endsWith('/v1/bridge/stream'))).toHaveLength(1)
    expect((await runCommand({ kind: 'snapshot' })).connected).toBe(false)

    // Transitioning false -> true clears the suppression latch and keeps updated cardBindings.
    boundary.authListener?.({
      connected: false,
      endpoint: 'https://cloud.metrodoros.example',
      token: 'metro-secret-token',
      cardBindings: [{ cardId: 'card-2', characterId: SECOND_CHARACTER_ID }],
    })
    boundary.authListener?.({
      connected: true,
      endpoint: 'https://cloud.metrodoros.example',
      token: 'metro-secret-token',
      cardBindings: [{ cardId: 'card-2', characterId: SECOND_CHARACTER_ID }],
    })
    await vi.waitFor(() => {
      expect(calls.filter(c => c.url.endsWith('/v1/bridge/stream'))).toHaveLength(2)
    })

    await syncTurn({ characterId: 'card-2', role: 'user', content: 'After latch reset', turnId: 'turn-latch' })
    expect(calls.find(c => c.url.endsWith('/v1/bridge/turns'))?.body).toMatchObject({
      character_id: SECOND_CHARACTER_ID,
      content: 'After latch reset',
    })
  })

  it('cancels unused response bodies, aborts turn retry wait on disconnect, skips stale auth ack, and logs ack HTTP status', async () => {
    const cancelSpies: Array<{ url: string, spy: ReturnType<typeof vi.fn> }> = []
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const futureExpiry = new Date(Date.now() + 60_000).toISOString()

    function trackedResponse(url: string, status: number): Response {
      const spy = vi.fn(async () => undefined)
      cancelSpies.push({ url, spy })
      const stream = new ReadableStream<Uint8Array>({ cancel: spy })
      return new Response(stream, { status })
    }

    let streamHit = 0
    let releaseSpeak: ((result: MuseSpeakResult) => void) | undefined
    boundary.speak.mockImplementationOnce(async () => await new Promise<MuseSpeakResult>((resolve) => {
      releaseSpeak = resolve
    }))

    const ackUrls: string[] = []
    const fetchMock: typeof globalThis.fetch = async (input) => {
      const url = String(input)
      if (url.endsWith('/v1/bridge/stream')) {
        streamHit += 1
        if (streamHit === 1)
          return trackedResponse(url, 503)
        return new Response(createSseStream([
          new TextEncoder().encode(`event: speak_delivery\ndata: ${JSON.stringify({
            delivery_id: VALID_DELIVERY_ID,
            character_id: VALID_CHARACTER_ID,
            kind: 'proactive',
            text: 'First delivery',
            emotion: 'happy',
            expires_at: futureExpiry,
          })}\n\n`),
        ], true), { status: 200 })
      }
      if (url.includes('/deliveries/')) {
        ackUrls.push(url)
        return trackedResponse(url, 500)
      }
      if (url.endsWith('/v1/bridge/turns'))
        return trackedResponse(url, 503)
      return trackedResponse(url, 200)
    }

    vi.useFakeTimers()
    await setup(fetchMock)
    await registerHostWindow({ active: true })

    await runCommand({ kind: 'connect', endpoint: 'https://muse.example.com', token: 'secret-body-token' })
    await flushMicrotasks()
    expect(streamHit).toBe(1)
    expect(cancelSpies.some(entry => entry.url.endsWith('/v1/bridge/stream') && entry.spy.mock.calls.length === 1)).toBe(true)

    // Advance 1s backoff to reach the second stream attempt, which emits speak_delivery and host-state.
    await vi.advanceTimersByTimeAsync(1000)
    await flushMicrotasks(12)
    expect(boundary.speak).toHaveBeenCalledTimes(1)
    expect(cancelSpies.some(entry => entry.url.endsWith('/v1/bridge/host-state') && entry.spy.mock.calls.length === 1)).toBe(true)

    // Start a failing turn sync and abort it via disconnect before the 250ms retry wait finishes.
    const turnPromise = syncTurn({ characterId: VALID_CHARACTER_ID, role: 'user', content: 'Will abort retry', turnId: 'turn-abort' })
    await flushMicrotasks()
    await runCommand({ kind: 'disconnect' })
    await turnPromise
    expect(cancelSpies.filter(entry => entry.url.endsWith('/v1/bridge/turns'))).toHaveLength(1)
    expect(cancelSpies.find(entry => entry.url.endsWith('/v1/bridge/turns'))?.spy).toHaveBeenCalledTimes(1)

    // Resolve the in-flight speak call after disconnect; activeAuth !== auth must prevent sending /ack.
    releaseSpeak?.({ outcome: 'spoken' })
    await flushMicrotasks()
    expect(ackUrls).toHaveLength(0)

    // Verify !response.ok ack logging prints status without token, and cancels response.body.
    await runCommand({ kind: 'connect', endpoint: 'https://muse.example.com', token: 'secret-ack-token' })
    await flushMicrotasks(12)
    // Trigger an expired delivery on a fresh SSE stream.
    await stopService!()
    stopService = undefined

    const ackLogCalls: RecordedFetchCall[] = []
    const expiredStream = `event: speak_delivery\ndata: ${JSON.stringify({
      delivery_id: SECOND_DELIVERY_ID,
      character_id: VALID_CHARACTER_ID,
      kind: 'reminder',
      text: 'Expired ack log test',
      emotion: 'sad',
      expires_at: new Date(Date.now() - 10_000).toISOString(),
    })}\n\n`
    await setup(async (input, init) => {
      const url = String(input)
      ackLogCalls.push({ url, method: init?.method ?? 'GET', headers: normalizeHeaders(init?.headers) })
      if (url.endsWith('/v1/bridge/stream'))
        return new Response(createSseStream([new TextEncoder().encode(expiredStream)], true), { status: 200 })
      return trackedResponse(url, 502)
    })
    await registerHostWindow({ active: true })
    await runCommand({ kind: 'connect', endpoint: 'https://muse.example.com', token: 'secret-ack-token' })
    await flushMicrotasks(12)

    expect(warnSpy).toHaveBeenCalledWith('[muse-bridge] delivery acknowledgment failed', {
      deliveryId: SECOND_DELIVERY_ID,
      outcome: 'expired',
      status: 502,
    })
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('secret-ack-token')
    expect(cancelSpies.some(entry => entry.url.includes(`/deliveries/${SECOND_DELIVERY_ID}/ack`) && entry.spy.mock.calls.length === 1)).toBe(true)
  })
})

const CAPTURE_REQUEST_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const SECOND_CAPTURE_REQUEST_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const MAX_FRAME_BYTES = 307_200
const TARGET_FRAME_BYTES = 256_000
const ENDPOINT = 'https://muse.example.com'

interface FakeImageOptions {
  width: number
  /** Decides the JPEG size so a test can force the encoder to shrink or give up. */
  jpegBytes: (width: number, quality: number) => number
  empty?: boolean
}

function createFakeImage(options: FakeImageOptions) {
  return {
    isEmpty: () => options.empty ?? false,
    getSize: () => ({ width: options.width, height: Math.round(options.width * 9 / 16) }),
    resize: (resize: { width: number }) => createFakeImage({ ...options, width: resize.width }),
    toJPEG: (quality: number) => Buffer.alloc(options.jpegBytes(options.width, quality), 0xFF),
  }
}

function createFakeSource(id: string, name: string, image: ReturnType<typeof createFakeImage> = createFakeImage({ width: 1280, jpegBytes: () => 50_000 })) {
  return { id, name, thumbnail: image, display_id: '', appIcon: null }
}

/** Pushes SSE events into an open bridge stream after the test has set up the share state. */
function createLiveSse() {
  const encoder = new TextEncoder()
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined
  const stream = new ReadableStream<Uint8Array>({
    start(started) {
      controller = started
    },
  })
  return {
    stream,
    send: (event: string, data: string) => controller?.enqueue(encoder.encode(`event: ${event}\ndata: ${data}\n\n`)),
  }
}

function createBridgeFetch() {
  const calls: RecordedFetchCall[] = []
  // Every reconnect opens a new stream, so events always go to the latest one.
  let liveSse: ReturnType<typeof createLiveSse> | undefined
  const fetchMock: typeof globalThis.fetch = async (input, init) => {
    const url = String(input)
    const bodyText = typeof init?.body === 'string' ? init.body : undefined
    calls.push({
      url,
      method: init?.method ?? 'GET',
      headers: normalizeHeaders(init?.headers),
      body: bodyText ? JSON.parse(bodyText) : undefined,
    })
    if (url.endsWith('/v1/bridge/stream')) {
      liveSse = createLiveSse()
      return new Response(liveSse.stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }
    return new Response('{}', { status: 200 })
  }
  return {
    sse: {
      send: (event: string, data: string) => liveSse?.send(event, data),
    },
    fetchMock,
    frames: () => calls.filter(call => call.url.endsWith('/v1/bridge/window-frame')),
    hostStates: () => calls.filter(call => call.url.endsWith('/v1/bridge/host-state')),
    sharedTitles: () => calls
      .filter(call => call.url.endsWith('/v1/bridge/host-state'))
      .map(call => (call.body as { shared_window_title: string | null }).shared_window_title),
  }
}

async function invokeWindowHandler<T>(event: unknown, input?: unknown): Promise<T> {
  const handler = boundary.handlers.get(event)
  if (!handler)
    throw new Error('Missing window share handler')
  return await handler(input) as T
}

const listWindows = () => invokeWindowHandler<MuseWindowSourceSummary[]>(museBridgeListWindows)
const getWindowShare = () => invokeWindowHandler<MuseWindowShareState>(museBridgeGetWindowShare)
const setWindowShare = (input: unknown) => invokeWindowHandler<MuseWindowShareState>(museBridgeSetWindowShare, input)

function pushedWindowShareStates(): unknown[] {
  return boundary.emitted.filter(entry => entry.event === museBridgeWindowShareState).map(entry => entry.body)
}

async function connectBridge(bridge: ReturnType<typeof createBridgeFetch>) {
  await setup(bridge.fetchMock)
  await registerHostWindow()
  await runCommand({ kind: 'connect', endpoint: ENDPOINT, token: 'window-share-token' })
  await vi.waitFor(() => expect(bridge.hostStates().length).toBeGreaterThanOrEqual(1))
}

describe('setupMuseBridgeService window share', () => {
  it('lists only named window sources, drops screens, and skips thumbnails', async () => {
    boundary.getSources.mockResolvedValue([
      createFakeSource('screen:0:0', 'Entire screen'),
      createFakeSource('window:11:0', 'Notepad'),
      createFakeSource('window:12:0', '   '),
      createFakeSource('window:13:0', 'Calculator'),
    ])
    await setup(createBridgeFetch().fetchMock)

    await expect(listWindows()).resolves.toEqual([
      { sourceId: 'window:11:0', name: 'Notepad' },
      { sourceId: 'window:13:0', name: 'Calculator' },
    ])
    expect(boundary.getSources).toHaveBeenCalledWith({
      types: ['window'],
      thumbnailSize: { width: 0, height: 0 },
      fetchWindowIcons: false,
    })
  })

  it('starts off, rejects screen and malformed requests, and keeps state and host-state unchanged', async () => {
    boundary.getSources.mockResolvedValue([
      createFakeSource('screen:0:0', 'Entire screen'),
      createFakeSource('window:11:0', 'Notepad'),
    ])
    const bridge = createBridgeFetch()
    await connectBridge(bridge)
    await expect(getWindowShare()).resolves.toEqual({ enabled: false, sourceId: null, windowTitle: null })
    const hostStateCount = bridge.hostStates().length

    for (const input of [
      { enabled: true, sourceId: 'screen:0:0' },
      { enabled: true, sourceId: 'screen:1:0' },
      { enabled: true, sourceId: 'desktop' },
      { enabled: true },
      { enabled: true, sourceId: 'window:11:0', windowTitle: 'Spoofed title' },
      { enabled: false, sourceId: 'window:11:0' },
      { enabled: 'yes', sourceId: 'window:11:0' },
      null,
    ]) {
      await expect(setWindowShare(input)).rejects.toThrow('muse_bridge.command_invalid')
    }
    await expect(setWindowShare({ enabled: true, sourceId: 'window:99:0' })).rejects.toThrow('muse_bridge.window_not_found')

    await flushMicrotasks()
    await expect(getWindowShare()).resolves.toEqual({ enabled: false, sourceId: null, windowTitle: null })
    expect(bridge.hostStates()).toHaveLength(hostStateCount)
    expect(pushedWindowShareStates()).toEqual([])
    expect(boundary.getSources).toHaveBeenCalledTimes(1)
  })

  it('takes the window title from Electron and reports each state change to Metrodoros and the renderer', async () => {
    boundary.getSources.mockResolvedValue([
      createFakeSource('window:11:0', 'Notepad'),
      createFakeSource('window:13:0', 'Calculator'),
      createFakeSource('window:14:0', 'x'.repeat(600)),
    ])
    const bridge = createBridgeFetch()
    await connectBridge(bridge)

    await expect(setWindowShare({ enabled: true, sourceId: 'window:11:0' })).resolves.toEqual({
      enabled: true,
      sourceId: 'window:11:0',
      windowTitle: 'Notepad',
    })
    await expect(setWindowShare({ enabled: true, sourceId: 'window:11:0' })).resolves.toMatchObject({ windowTitle: 'Notepad' })
    await setWindowShare({ enabled: true, sourceId: 'window:13:0' })
    await setWindowShare({ enabled: true, sourceId: 'window:14:0' })
    await setWindowShare({ enabled: false })
    await setWindowShare({ enabled: false })

    await vi.waitFor(() => {
      expect(bridge.sharedTitles()).toEqual([null, 'Notepad', 'Calculator', 'x'.repeat(500), null])
    })
    expect(pushedWindowShareStates()).toEqual([
      { enabled: true, sourceId: 'window:11:0', windowTitle: 'Notepad' },
      { enabled: true, sourceId: 'window:13:0', windowTitle: 'Calculator' },
      { enabled: true, sourceId: 'window:14:0', windowTitle: 'x'.repeat(500) },
      { enabled: false, sourceId: null, windowTitle: null },
    ])
  })

  it('keeps the share state while disconnected and reports it after every reconnect', async () => {
    boundary.getSources.mockResolvedValue([createFakeSource('window:11:0', 'Notepad')])
    const bridge = createBridgeFetch()
    await setup(bridge.fetchMock)
    await registerHostWindow()

    await setWindowShare({ enabled: true, sourceId: 'window:11:0' })
    await flushMicrotasks()
    expect(bridge.hostStates()).toHaveLength(0)

    await runCommand({ kind: 'connect', endpoint: ENDPOINT, token: 'window-share-token' })
    await vi.waitFor(() => expect(bridge.sharedTitles()).toEqual(['Notepad']))

    await runCommand({ kind: 'disconnect' })
    await expect(getWindowShare()).resolves.toMatchObject({ enabled: true, windowTitle: 'Notepad' })
    await runCommand({ kind: 'connect', endpoint: ENDPOINT, token: 'window-share-token' })
    await vi.waitFor(() => expect(bridge.sharedTitles()).toEqual(['Notepad', 'Notepad']))
  })

  it('answers capture_window_request with shared:false and never calls getSources while sharing is off', async () => {
    const bridge = createBridgeFetch()
    await connectBridge(bridge)

    bridge.sse.send('capture_window_request', JSON.stringify({ request_id: CAPTURE_REQUEST_ID }))
    await vi.waitFor(() => expect(bridge.frames()).toHaveLength(1))

    expect(bridge.frames()[0].body).toEqual({ request_id: CAPTURE_REQUEST_ID, shared: false })
    expect(boundary.getSources).not.toHaveBeenCalled()
    expect(bridge.frames()[0].headers.authorization).toBe('Bearer window-share-token')
  })

  it('ignores invalid JSON, invalid request ids, and replayed requests', async () => {
    const bridge = createBridgeFetch()
    await connectBridge(bridge)

    bridge.sse.send('capture_window_request', '{broken-json')
    bridge.sse.send('capture_window_request', JSON.stringify({ request_id: '1' }))
    bridge.sse.send('capture_window_request', JSON.stringify({}))
    bridge.sse.send('capture_window_request', JSON.stringify({ request_id: CAPTURE_REQUEST_ID }))
    await vi.waitFor(() => expect(bridge.frames()).toHaveLength(1))
    bridge.sse.send('capture_window_request', JSON.stringify({ request_id: CAPTURE_REQUEST_ID.toUpperCase() }))
    bridge.sse.send('capture_window_request', JSON.stringify({ request_id: SECOND_CAPTURE_REQUEST_ID }))
    await vi.waitFor(() => expect(bridge.frames()).toHaveLength(2))

    expect(bridge.frames().map(call => (call.body as { request_id: string }).request_id)).toEqual([
      CAPTURE_REQUEST_ID,
      SECOND_CAPTURE_REQUEST_ID,
    ])
  })

  it('shrinks a huge thumbnail into one JPEG frame below the Metrodoros limit without touching the disk', async () => {
    const hugeImage = createFakeImage({ width: 1280, jpegBytes: (width, quality) => width * quality * 5 })
    boundary.getSources.mockResolvedValue([
      createFakeSource('screen:0:0', 'Entire screen'),
      createFakeSource('window:11:0', 'Notepad', hugeImage),
    ])
    const bridge = createBridgeFetch()
    await connectBridge(bridge)
    await setWindowShare({ enabled: true, sourceId: 'window:11:0' })
    boundary.getSources.mockClear()

    bridge.sse.send('capture_window_request', JSON.stringify({ request_id: CAPTURE_REQUEST_ID }))
    await vi.waitFor(() => expect(bridge.frames()).toHaveLength(1))

    const frame = bridge.frames()[0].body as Record<string, unknown>
    expect(Object.keys(frame).sort()).toEqual(['data_base64', 'mime_type', 'request_id', 'shared', 'window_title'])
    expect(frame.request_id).toBe(CAPTURE_REQUEST_ID)
    expect(frame.shared).toBe(true)
    expect(['image/webp', 'image/jpeg']).toContain(frame.mime_type)
    expect(frame.window_title).toBe('Notepad')
    const decodedBytes = Buffer.from(frame.data_base64 as string, 'base64').byteLength
    expect(decodedBytes).toBeGreaterThan(0)
    expect(decodedBytes).toBeLessThanOrEqual(TARGET_FRAME_BYTES)
    expect(decodedBytes).toBeLessThan(MAX_FRAME_BYTES)
    expect(boundary.getSources).toHaveBeenCalledTimes(1)
    expect(boundary.getSources).toHaveBeenCalledWith({
      types: ['window'],
      thumbnailSize: { width: 1280, height: 1280 },
      fetchWindowIcons: false,
    })
    expect(diskWrites.calls).toEqual([])
    await expect(getWindowShare()).resolves.toMatchObject({ enabled: true, sourceId: 'window:11:0' })
  })

  it('sends the smallest frame when no encoding reaches the target but one stays below the hard limit', async () => {
    boundary.getSources.mockResolvedValue([
      createFakeSource('window:11:0', 'Notepad', createFakeImage({ width: 1280, jpegBytes: () => 300_000 })),
    ])
    const bridge = createBridgeFetch()
    await connectBridge(bridge)
    await setWindowShare({ enabled: true, sourceId: 'window:11:0' })

    bridge.sse.send('capture_window_request', JSON.stringify({ request_id: CAPTURE_REQUEST_ID }))
    await vi.waitFor(() => expect(bridge.frames()).toHaveLength(1))

    const frame = bridge.frames()[0].body as { shared: boolean, data_base64: string }
    expect(frame.shared).toBe(true)
    expect(Buffer.from(frame.data_base64, 'base64').byteLength).toBe(300_000)
  })

  it('refuses to send a frame that stays at or above the hard limit and keeps sharing on', async () => {
    boundary.getSources.mockResolvedValue([
      createFakeSource('window:11:0', 'Notepad', createFakeImage({ width: 1280, jpegBytes: () => MAX_FRAME_BYTES })),
    ])
    const bridge = createBridgeFetch()
    await connectBridge(bridge)
    await setWindowShare({ enabled: true, sourceId: 'window:11:0' })

    bridge.sse.send('capture_window_request', JSON.stringify({ request_id: CAPTURE_REQUEST_ID }))
    await vi.waitFor(() => expect(bridge.frames()).toHaveLength(1))

    expect(bridge.frames()[0].body).toEqual({ request_id: CAPTURE_REQUEST_ID, shared: false, reason: 'frame_too_large' })
    await expect(getWindowShare()).resolves.toMatchObject({ enabled: true, sourceId: 'window:11:0' })
  })

  it.each([
    ['the window is gone', () => []],
    ['the thumbnail is empty', () => [createFakeSource('window:11:0', 'Notepad', createFakeImage({ width: 0, jpegBytes: () => 0, empty: true }))]],
    ['only a screen with the same name is left', () => [createFakeSource('screen:0:0', 'Notepad')]],
  ])('resets sharing, pushes the state, and clears host-state when %s', async (_name, sourcesAfterClose) => {
    const bridge = createBridgeFetch()
    boundary.getSources.mockResolvedValue([createFakeSource('window:11:0', 'Notepad')])
    await connectBridge(bridge)
    await setWindowShare({ enabled: true, sourceId: 'window:11:0' })
    await vi.waitFor(() => expect(bridge.sharedTitles()).toEqual([null, 'Notepad']))
    boundary.emitted.length = 0
    boundary.getSources.mockResolvedValue(sourcesAfterClose())

    bridge.sse.send('capture_window_request', JSON.stringify({ request_id: CAPTURE_REQUEST_ID }))
    await vi.waitFor(() => expect(bridge.frames()).toHaveLength(1))

    expect(bridge.frames()[0].body).toEqual({ request_id: CAPTURE_REQUEST_ID, shared: false })
    await expect(getWindowShare()).resolves.toEqual({ enabled: false, sourceId: null, windowTitle: null })
    expect(pushedWindowShareStates()).toEqual([{ enabled: false, sourceId: null, windowTitle: null }])
    await vi.waitFor(() => expect(bridge.sharedTitles()).toEqual([null, 'Notepad', null]))
  })

  it('answers shared:false when Electron fails, and keeps the share state', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const bridge = createBridgeFetch()
    boundary.getSources.mockResolvedValue([createFakeSource('window:11:0', 'Notepad')])
    await connectBridge(bridge)
    await setWindowShare({ enabled: true, sourceId: 'window:11:0' })
    boundary.getSources.mockRejectedValue(new Error('capture exploded'))

    bridge.sse.send('capture_window_request', JSON.stringify({ request_id: CAPTURE_REQUEST_ID }))
    await vi.waitFor(() => expect(bridge.frames()).toHaveLength(1))

    expect(bridge.frames()[0].body).toEqual({ request_id: CAPTURE_REQUEST_ID, shared: false, reason: 'capture_failed' })
    expect(warnSpy).toHaveBeenCalledWith('[muse-bridge] failed to capture shared window', {
      requestId: CAPTURE_REQUEST_ID,
      message: 'capture exploded',
    })
    await expect(getWindowShare()).resolves.toMatchObject({ enabled: true })
  })

  it('sends no image when the user stops sharing while Electron captures', async () => {
    const bridge = createBridgeFetch()
    boundary.getSources.mockResolvedValue([createFakeSource('window:11:0', 'Notepad')])
    await connectBridge(bridge)
    await setWindowShare({ enabled: true, sourceId: 'window:11:0' })

    let releaseCapture: ((sources: unknown[]) => void) | undefined
    boundary.getSources.mockImplementationOnce(async () => await new Promise<unknown[]>((resolve) => {
      releaseCapture = resolve
    }))
    bridge.sse.send('capture_window_request', JSON.stringify({ request_id: CAPTURE_REQUEST_ID }))
    await vi.waitFor(() => expect(releaseCapture).toBeTypeOf('function'))

    await setWindowShare({ enabled: false })
    releaseCapture?.([createFakeSource('window:11:0', 'Notepad')])
    await vi.waitFor(() => expect(bridge.frames()).toHaveLength(1))

    expect(bridge.frames()[0].body).toEqual({ request_id: CAPTURE_REQUEST_ID, shared: false })
  })

  it('keeps sharing off when a stop request overtakes a start request that is still listing windows', async () => {
    const bridge = createBridgeFetch()
    boundary.getSources.mockResolvedValue([createFakeSource('window:11:0', 'Notepad')])
    await connectBridge(bridge)
    const hostStateCount = bridge.hostStates().length

    let releaseList: ((sources: unknown[]) => void) | undefined
    boundary.getSources.mockImplementationOnce(async () => await new Promise<unknown[]>((resolve) => {
      releaseList = resolve
    }))
    const pendingStart = setWindowShare({ enabled: true, sourceId: 'window:11:0' })
    await vi.waitFor(() => expect(releaseList).toBeTypeOf('function'))

    await expect(setWindowShare({ enabled: false })).resolves.toEqual({ enabled: false, sourceId: null, windowTitle: null })
    releaseList?.([createFakeSource('window:11:0', 'Notepad')])

    await expect(pendingStart).resolves.toEqual({ enabled: false, sourceId: null, windowTitle: null })
    await flushMicrotasks()
    await expect(getWindowShare()).resolves.toEqual({ enabled: false, sourceId: null, windowTitle: null })
    expect(pushedWindowShareStates()).toEqual([])
    expect(bridge.hostStates()).toHaveLength(hostStateCount)
    expect(bridge.sharedTitles().at(-1)).toBeNull()

    bridge.sse.send('capture_window_request', JSON.stringify({ request_id: CAPTURE_REQUEST_ID }))
    await vi.waitFor(() => expect(bridge.frames()).toHaveLength(1))
    expect(bridge.frames()[0].body).toEqual({ request_id: CAPTURE_REQUEST_ID, shared: false })
  })

  it('ends with the stop when it overtakes a start after sharing was already on', async () => {
    const bridge = createBridgeFetch()
    boundary.getSources.mockResolvedValue([
      createFakeSource('window:11:0', 'Notepad'),
      createFakeSource('window:13:0', 'Calculator'),
    ])
    await connectBridge(bridge)
    await setWindowShare({ enabled: true, sourceId: 'window:11:0' })

    let releaseList: ((sources: unknown[]) => void) | undefined
    boundary.getSources.mockImplementationOnce(async () => await new Promise<unknown[]>((resolve) => {
      releaseList = resolve
    }))
    const pendingStart = setWindowShare({ enabled: true, sourceId: 'window:13:0' })
    await vi.waitFor(() => expect(releaseList).toBeTypeOf('function'))
    await setWindowShare({ enabled: false })
    releaseList?.([createFakeSource('window:13:0', 'Calculator')])
    await pendingStart

    await expect(getWindowShare()).resolves.toEqual({ enabled: false, sourceId: null, windowTitle: null })
    expect(pushedWindowShareStates().at(-1)).toEqual({ enabled: false, sourceId: null, windowTitle: null })
    await vi.waitFor(() => expect(bridge.sharedTitles()).toEqual([null, 'Notepad', null]))
  })

  it('lets the newest start win when an older start finishes later', async () => {
    const bridge = createBridgeFetch()
    boundary.getSources.mockResolvedValue([
      createFakeSource('window:11:0', 'Notepad'),
      createFakeSource('window:13:0', 'Calculator'),
    ])
    await connectBridge(bridge)

    const releases: Array<(sources: unknown[]) => void> = []
    boundary.getSources.mockImplementation(async () => await new Promise<unknown[]>((resolve) => {
      releases.push(resolve)
    }))
    const startA = setWindowShare({ enabled: true, sourceId: 'window:11:0' })
    await vi.waitFor(() => expect(releases).toHaveLength(1))
    const startB = setWindowShare({ enabled: true, sourceId: 'window:13:0' })
    await vi.waitFor(() => expect(releases).toHaveLength(2))

    const sources = [createFakeSource('window:11:0', 'Notepad'), createFakeSource('window:13:0', 'Calculator')]
    releases[1](sources)
    await expect(startB).resolves.toEqual({ enabled: true, sourceId: 'window:13:0', windowTitle: 'Calculator' })
    releases[0](sources)
    await expect(startA).resolves.toEqual({ enabled: true, sourceId: 'window:13:0', windowTitle: 'Calculator' })

    await expect(getWindowShare()).resolves.toEqual({ enabled: true, sourceId: 'window:13:0', windowTitle: 'Calculator' })
    expect(pushedWindowShareStates()).toEqual([{ enabled: true, sourceId: 'window:13:0', windowTitle: 'Calculator' }])
    await vi.waitFor(() => expect(bridge.sharedTitles()).toEqual([null, 'Calculator']))
  })

  it('sends no image when the user stops and picks the same window again while Electron captures', async () => {
    const bridge = createBridgeFetch()
    boundary.getSources.mockResolvedValue([createFakeSource('window:11:0', 'Notepad')])
    await connectBridge(bridge)
    await setWindowShare({ enabled: true, sourceId: 'window:11:0' })

    let releaseCapture: ((sources: unknown[]) => void) | undefined
    boundary.getSources.mockImplementationOnce(async () => await new Promise<unknown[]>((resolve) => {
      releaseCapture = resolve
    }))
    bridge.sse.send('capture_window_request', JSON.stringify({ request_id: CAPTURE_REQUEST_ID }))
    await vi.waitFor(() => expect(releaseCapture).toBeTypeOf('function'))

    await setWindowShare({ enabled: false })
    await setWindowShare({ enabled: true, sourceId: 'window:11:0' })
    releaseCapture?.([createFakeSource('window:11:0', 'Notepad')])
    await vi.waitFor(() => expect(bridge.frames()).toHaveLength(1))

    expect(bridge.frames()[0].body).toEqual({ request_id: CAPTURE_REQUEST_ID, shared: false })
    await expect(getWindowShare()).resolves.toMatchObject({ enabled: true, sourceId: 'window:11:0' })
  })

  it('does not let a capture event or a renderer command turn sharing on', async () => {
    boundary.getSources.mockResolvedValue([createFakeSource('window:11:0', 'Notepad')])
    const bridge = createBridgeFetch()
    await connectBridge(bridge)

    bridge.sse.send('capture_window_request', JSON.stringify({ request_id: CAPTURE_REQUEST_ID, enabled: true, source_id: 'window:11:0' }))
    await vi.waitFor(() => expect(bridge.frames()).toHaveLength(1))
    await expect(runCommand({
      kind: 'set-speech-state',
      speechState: 'idle',
      sharedWindowTitle: 'Spoofed title',
    })).rejects.toThrow('muse_bridge.command_invalid')

    await expect(getWindowShare()).resolves.toEqual({ enabled: false, sourceId: null, windowTitle: null })
    expect(bridge.frames()[0].body).toEqual({ request_id: CAPTURE_REQUEST_ID, shared: false })
    expect(bridge.sharedTitles().every(title => title === null)).toBe(true)
  })
})
