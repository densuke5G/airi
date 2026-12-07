import type {
  MuseBridgeCommand,
  MuseBridgeSnapshot,
  MuseSpeakDelivery,
  MuseSpeakOutcome,
  MuseSpeechState,
  MuseSyncTurnInput,
} from '@proj-airi/stage-ui/services/muse/contracts'
import type { IpcMain, BrowserWindow as Window } from 'electron'
import type { Lifecycle } from 'injeca'

import type { MetrodorosBridgeAuthState } from '../metrodoros'

import { join } from 'node:path'

import { defineInvoke, defineInvokeHandler } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/electron/main'
import { errorMessageFrom } from '@moeru/std'
import { emptyMuseBridgeSnapshot } from '@proj-airi/stage-ui/services/muse/contracts'
import { app, BrowserWindow } from 'electron'

import * as v from 'valibot'

import {
  museBridgeCommand,
  museBridgeRegisterHost,
  museBridgeSnapshot,
  museBridgeSpeak,
  museBridgeStop,
  museBridgeSyncTurn,
} from '../../../../shared/eventa/muse-bridge'
import { EncryptedRecordStore } from '../metrodoros/encrypted-record-store'

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ISO_8601_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/
const MAX_PROCESSED_DELIVERIES = 1000
const MAX_SYNCED_TURNS = 512
const RECONNECT_BASE_DELAY_MS = 1000
const RECONNECT_MAX_DELAY_MS = 30_000
const MAX_TURN_CONTENT_LENGTH = 8000

const savedCredentialSchema = v.strictObject({
  version: v.literal(1),
  endpoint: v.pipe(v.string(), v.minLength(1), v.maxLength(512)),
  token: v.pipe(v.string(), v.minLength(1), v.maxLength(4096), v.check(value => !/[\r\n\0]/.test(value))),
  autoConnect: v.boolean(),
})

const commandSchema = v.variant('kind', [
  v.strictObject({ kind: v.picklist(['snapshot', 'disconnect']) }),
  v.strictObject({
    kind: v.literal('connect'),
    endpoint: v.pipe(v.string(), v.minLength(1), v.maxLength(512)),
    token: v.pipe(v.string(), v.minLength(1), v.maxLength(4096), v.check(value => !/[\r\n\0]/.test(value))),
  }),
  v.strictObject({ kind: v.literal('set-meeting-mute'), enabled: v.boolean() }),
  v.strictObject({
    kind: v.literal('set-speech-state'),
    speechState: v.picklist(['idle', 'busy', 'unknown']),
    activeCharacterId: v.optional(v.nullable(v.pipe(v.string(), v.maxLength(256)))),
    sharedWindowTitle: v.optional(v.nullable(v.pipe(v.string(), v.maxLength(500)))),
  }),
])

const registerHostSchema = v.strictObject({
  active: v.boolean(),
})

const syncTurnSchema = v.strictObject({
  characterId: v.pipe(v.string(), v.minLength(1), v.maxLength(256)),
  role: v.picklist(['user', 'assistant']),
  content: v.pipe(v.string(), v.minLength(1), v.maxLength(32000)),
  turnId: v.pipe(v.string(), v.minLength(1), v.maxLength(256)),
})

const sseSpeakDeliverySchema = v.object({
  delivery_id: v.pipe(v.string(), v.regex(UUID_V4_REGEX)),
  character_id: v.pipe(v.string(), v.regex(UUID_V4_REGEX)),
  kind: v.picklist(['proactive', 'reminder', 'timer', 'reply']),
  text: v.pipe(
    v.string(),
    v.check((value) => {
      if (!value.trim())
        return false
      const codePoints = [...value].length
      return codePoints >= 1 && codePoints <= 200
    }),
  ),
  emotion: v.picklist(['neutral', 'happy', 'sad', 'angry', 'surprised', 'think', 'awkward']),
  expires_at: v.pipe(
    v.string(),
    v.regex(ISO_8601_REGEX),
    v.check(value => Number.isFinite(Date.parse(value))),
  ),
})

interface BridgeAuth {
  endpoint: string
  token: string
  source: 'explicit' | 'metrodoros'
}

interface ParsedSseEvent {
  event: string
  data: string
  id?: string
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === '127.0.0.1'
    || lower === 'localhost'
    || lower === '[::1]'
    || lower === '::1'
    || /^127(?:\.\d{1,3}){3}$/.test(lower)
}

function validateBridgeEndpoint(endpoint: string): string {
  if (typeof endpoint !== 'string' || !endpoint.trim())
    throw new Error('muse_bridge.endpoint_invalid')

  let url: URL
  try {
    url = new URL(endpoint)
  }
  catch {
    throw new Error('muse_bridge.endpoint_invalid')
  }

  const isLoopback = isLoopbackHost(url.hostname)
  const allowedProtocol = (url.protocol === 'http:' && isLoopback) || (url.protocol === 'https:' && !isLoopback)
  if (!allowedProtocol || url.username || url.password || url.search || url.hash)
    throw new Error('muse_bridge.endpoint_invalid')
  if ((url.pathname !== '/' && url.pathname !== '') || endpoint !== url.origin)
    throw new Error('muse_bridge.endpoint_invalid')

  return url.origin
}

function addBounded(set: Set<string>, value: string, limit: number): void {
  if (set.has(value))
    return
  if (set.size >= limit) {
    const oldest = set.values().next().value
    if (oldest !== undefined)
      set.delete(oldest)
  }
  set.add(value)
}

function delayWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted)
    return Promise.resolve()

  return new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout>
    const finish = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', finish)
      resolve()
    }
    timer = setTimeout(finish, ms)
    signal?.addEventListener('abort', finish, { once: true })
  })
}

async function cancelResponseBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined)
}

async function consumeSseStream(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onEvent: (event: ParsedSseEvent) => void,
): Promise<void> {
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let skipLeadingLf = false
  let eventName = ''
  let dataLines: string[] = []
  let lastEventId: string | undefined

  const dispatch = () => {
    if (dataLines.length === 0) {
      eventName = ''
      return
    }
    onEvent({
      event: eventName || 'message',
      data: dataLines.join('\n'),
      id: lastEventId,
    })
    eventName = ''
    dataLines = []
  }

  const processLine = (line: string) => {
    if (line === '') {
      dispatch()
      return
    }
    if (line.startsWith(':'))
      return
    const colonIndex = line.indexOf(':')
    const field = colonIndex === -1 ? line : line.slice(0, colonIndex)
    const rawValue = colonIndex === -1 ? '' : line.slice(colonIndex + 1)
    const value = rawValue.startsWith(' ') ? rawValue.slice(1) : rawValue

    if (field === 'event')
      eventName = value
    else if (field === 'data')
      dataLines.push(value)
    else if (field === 'id' && !value.includes('\0'))
      lastEventId = value
  }

  const onAbort = () => {
    void reader.cancel().catch(() => undefined)
  }
  signal.addEventListener('abort', onAbort, { once: true })

  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read()
      if (done) {
        const trailing = decoder.decode()
        if (trailing)
          buffer += trailing
        if (buffer)
          processLine(buffer)
        break
      }

      let chunkText = decoder.decode(value, { stream: true })
      if (skipLeadingLf && chunkText.length > 0) {
        if (chunkText.startsWith('\n'))
          chunkText = chunkText.slice(1)
        skipLeadingLf = false
      }
      if (chunkText.endsWith('\r'))
        skipLeadingLf = true

      buffer += chunkText
      const lines = buffer.split(/\r\n|\r|\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines)
        processLine(line)
    }
  }
  finally {
    signal.removeEventListener('abort', onAbort)
    await reader.cancel().catch(() => undefined)
  }
}

export interface SetupMuseBridgeOptions {
  ipcMain: IpcMain
  lifecycle: Lifecycle
  metrodoros?: {
    subscribeBridgeAuth: (listener: (state: MetrodorosBridgeAuthState) => void) => () => void
  }
  fetch?: typeof globalThis.fetch
}

/**
 * Main-process owner for outbound Metrodoros Muse bridge SSE streaming, delivery acknowledgments,
 * host state synchronization, and dual-conversation turn mirroring.
 */
export async function setupMuseBridgeService(options: SetupMuseBridgeOptions) {
  const fetchFn = options.fetch ?? globalThis.fetch
  const directory = join(app.getPath('userData'), 'muse-bridge')
  const credentials = new EncryptedRecordStore(directory, 'credential')
  const contexts = new Map<number, ReturnType<typeof createContext>>()
  const cleanups = new Map<number, () => void>()
  const processedDeliveries = new Set<string>()
  const inFlightDeliveries = new Set<string>()
  const syncedTurns = new Set<string>()

  let snapshot: MuseBridgeSnapshot = emptyMuseBridgeSnapshot()
  let activeAuth: BridgeAuth | undefined
  let hostWindowId: number | undefined
  let speechState: MuseSpeechState = 'unknown'
  let sharedWindowTitle: string | null = null
  let activeCharacterId: string | null = null
  let cardBindings = new Map<string, string>()
  let streamController: AbortController | undefined
  let streamGeneration = 0
  let hostStateTail: Promise<void> = Promise.resolve()
  let metrodorosConnected = false
  let metrodorosAutoSuppressed = false
  let pendingAutoConnect: { endpoint: string, token: string } | undefined
  let hasSeenActiveHost = false
  let startupAutoConnectCancelled = false
  let disposed = false

  function publish(): void {
    const publicSnapshot: MuseBridgeSnapshot = {
      connected: snapshot.connected,
      endpoint: snapshot.endpoint,
      meetingMuted: snapshot.meetingMuted,
      lastError: snapshot.lastError,
    }
    for (const transport of contexts.values())
      transport.context.emit(museBridgeSnapshot, publicSnapshot)
  }

  function resolveCharacterUuid(id: string | null | undefined): string | null {
    if (!id)
      return null
    const mapped = cardBindings.get(id) ?? id
    return UUID_V4_REGEX.test(mapped) ? mapped.toLowerCase() : null
  }

  function activeHostTransport() {
    if (hostWindowId === undefined)
      return undefined
    return contexts.get(hostWindowId)
  }

  async function stopHostAudio(): Promise<void> {
    const transport = activeHostTransport()
    if (!transport)
      return
    await defineInvoke(transport.context, museBridgeStop)({ allAssistantAudio: true }).catch(() => false)
  }

  async function postJson(auth: BridgeAuth, path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
    return await fetchFn(`${auth.endpoint}${path}`, {
      method: 'POST',
      headers: {
        'authorization': `Bearer ${auth.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal,
      redirect: 'manual',
    })
  }

  function scheduleHostStateSync(): void {
    const auth = activeAuth
    if (!auth)
      return
    const payload = {
      online: snapshot.connected,
      meeting_muted: snapshot.meetingMuted,
      speech_state: speechState,
      shared_window_title: sharedWindowTitle,
      active_character_id: resolveCharacterUuid(activeCharacterId),
    }
    hostStateTail = hostStateTail.then(async () => {
      if (activeAuth !== auth)
        return
      try {
        const response = await postJson(auth, '/v1/bridge/host-state', payload)
        await cancelResponseBody(response)
      }
      catch {
        // Keep bridge host-state sync non-fatal so UI controls never block on transient network loss.
      }
    })
  }

  function releaseHostWindow(windowId: number): void {
    if (hostWindowId !== windowId)
      return
    hostWindowId = undefined
    speechState = 'unknown'
    scheduleHostStateSync()
  }

  async function acknowledgeDelivery(auth: BridgeAuth, deliveryId: string, outcome: MuseSpeakOutcome): Promise<void> {
    try {
      const response = await postJson(auth, `/v1/bridge/deliveries/${deliveryId}/ack`, { outcome })
      try {
        if (!response.ok) {
          console.warn('[muse-bridge] delivery acknowledgment failed', {
            deliveryId,
            outcome,
            status: response.status,
          })
        }
      }
      finally {
        await cancelResponseBody(response)
      }
    }
    catch (error) {
      console.warn('[muse-bridge] failed to acknowledge delivery', { deliveryId, outcome, message: errorMessageFrom(error) ?? 'unknown' })
    }
  }

  async function handleSpeakDelivery(auth: BridgeAuth, raw: unknown): Promise<void> {
    if (activeAuth !== auth)
      return

    const parsed = v.safeParse(sseSpeakDeliverySchema, raw)
    if (!parsed.success)
      return

    const deliveryId = parsed.output.delivery_id.toLowerCase()
    if (processedDeliveries.has(deliveryId) || inFlightDeliveries.has(deliveryId))
      return
    inFlightDeliveries.add(deliveryId)

    try {
      const expiresAtMs = Date.parse(parsed.output.expires_at)
      if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
        if (activeAuth !== auth)
          return
        addBounded(processedDeliveries, deliveryId, MAX_PROCESSED_DELIVERIES)
        await acknowledgeDelivery(auth, deliveryId, 'expired')
        return
      }

      const transport = activeHostTransport()
      if (!transport) {
        if (activeAuth !== auth)
          return
        addBounded(processedDeliveries, deliveryId, MAX_PROCESSED_DELIVERIES)
        await acknowledgeDelivery(auth, deliveryId, 'suppressed')
        return
      }

      const payload: MuseSpeakDelivery = {
        deliveryId,
        characterId: parsed.output.character_id.toLowerCase(),
        kind: parsed.output.kind,
        text: parsed.output.text,
        emotion: parsed.output.emotion,
        expiresAt: parsed.output.expires_at,
      }

      let outcome: MuseSpeakOutcome = 'suppressed'
      try {
        const result = await defineInvoke(transport.context, museBridgeSpeak)(payload)
        outcome = result.outcome
      }
      catch {
        outcome = 'suppressed'
      }

      if (activeAuth !== auth)
        return

      addBounded(processedDeliveries, deliveryId, MAX_PROCESSED_DELIVERIES)
      await acknowledgeDelivery(auth, deliveryId, outcome)
    }
    finally {
      inFlightDeliveries.delete(deliveryId)
    }
  }

  function handleSseEvent(auth: BridgeAuth, event: ParsedSseEvent): void {
    if (event.event !== 'speak_delivery')
      return

    let json: unknown
    try {
      json = JSON.parse(event.data)
    }
    catch {
      return
    }

    void handleSpeakDelivery(auth, json)
  }

  async function runStreamLoop(auth: BridgeAuth, generation: number, signal: AbortSignal): Promise<void> {
    const isCurrentGeneration = () => generation === streamGeneration
    let attempt = 0
    while (!signal.aborted && isCurrentGeneration()) {
      try {
        const response = await fetchFn(`${auth.endpoint}/v1/bridge/stream`, {
          method: 'GET',
          headers: {
            authorization: `Bearer ${auth.token}`,
            accept: 'text/event-stream',
          },
          signal,
          redirect: 'manual',
        })

        if (signal.aborted || !isCurrentGeneration()) {
          await cancelResponseBody(response)
          return
        }

        if (!response.ok || !response.body) {
          await cancelResponseBody(response)
          snapshot = {
            ...snapshot,
            connected: false,
            endpoint: auth.endpoint,
            lastError: response.status === 401 || response.status === 403 ? 'muse_bridge.unauthorized' : 'muse_bridge.connection_failed',
          }
          publish()
          const waitMs = Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_BASE_DELAY_MS * 2 ** Math.min(attempt, 5))
          attempt += 1
          await delayWithAbort(waitMs, signal)
          continue
        }

        attempt = 0
        snapshot = {
          ...snapshot,
          connected: true,
          endpoint: auth.endpoint,
          lastError: null,
        }
        publish()
        scheduleHostStateSync()

        await consumeSseStream(response.body, signal, event => handleSseEvent(auth, event))

        if (signal.aborted || !isCurrentGeneration())
          return

        snapshot = {
          ...snapshot,
          connected: false,
          lastError: 'muse_bridge.stream_disconnected',
        }
        publish()
      }
      catch {
        if (signal.aborted || !isCurrentGeneration())
          return

        snapshot = {
          ...snapshot,
          connected: false,
          endpoint: auth.endpoint,
          lastError: 'muse_bridge.connection_failed',
        }
        publish()
      }

      const waitMs = Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_BASE_DELAY_MS * 2 ** Math.min(attempt, 5))
      attempt += 1
      await delayWithAbort(waitMs, signal)
    }
  }

  function startStream(auth: BridgeAuth): void {
    streamGeneration += 1
    streamController?.abort()
    const controller = new AbortController()
    streamController = controller
    activeAuth = auth
    snapshot = {
      ...snapshot,
      endpoint: auth.endpoint,
      lastError: null,
    }
    publish()
    void runStreamLoop(auth, streamGeneration, controller.signal)
  }

  function stopStream(clearEndpoint = false): void {
    streamGeneration += 1
    streamController?.abort()
    streamController = undefined
    activeAuth = undefined
    snapshot = {
      ...snapshot,
      connected: false,
      endpoint: clearEndpoint ? null : snapshot.endpoint,
      lastError: null,
    }
    publish()
  }

  async function saveExplicitCredentials(endpoint: string, token: string, autoConnect: boolean): Promise<void> {
    try {
      await credentials.write({ version: 1, endpoint, token, autoConnect })
    }
    catch {
      // Encrypted storage may be unavailable in headless or test environments.
    }
  }

  async function handleCommand(raw: MuseBridgeCommand): Promise<MuseBridgeSnapshot> {
    const parsed = v.safeParse(commandSchema, raw)
    if (!parsed.success)
      throw new Error('muse_bridge.command_invalid')
    const command = parsed.output
    switch (command.kind) {
      case 'snapshot':
        return { ...snapshot }
      case 'connect': {
        const endpoint = validateBridgeEndpoint(command.endpoint)
        startupAutoConnectCancelled = true
        pendingAutoConnect = undefined
        metrodorosAutoSuppressed = false
        await saveExplicitCredentials(endpoint, command.token, true)
        startStream({ endpoint, token: command.token, source: 'explicit' })
        return { ...snapshot }
      }
      case 'disconnect': {
        startupAutoConnectCancelled = true
        pendingAutoConnect = undefined
        metrodorosAutoSuppressed = true
        if (activeAuth?.source !== 'metrodoros')
          await credentials.forget().catch(() => undefined)
        stopStream(true)
        return { ...snapshot }
      }
      case 'set-meeting-mute': {
        const changed = snapshot.meetingMuted !== command.enabled
        snapshot = { ...snapshot, meetingMuted: command.enabled }
        if (changed)
          publish()
        if (command.enabled)
          await stopHostAudio()
        if (changed)
          scheduleHostStateSync()
        return { ...snapshot }
      }
      case 'set-speech-state': {
        const nextTitle = command.sharedWindowTitle === undefined ? sharedWindowTitle : command.sharedWindowTitle
        const nextCharacter = command.activeCharacterId === undefined ? activeCharacterId : command.activeCharacterId
        const changed = speechState !== command.speechState
          || activeCharacterId !== nextCharacter
          || sharedWindowTitle !== nextTitle
        speechState = command.speechState
        activeCharacterId = nextCharacter
        sharedWindowTitle = nextTitle
        if (changed)
          scheduleHostStateSync()
        return { ...snapshot }
      }
    }
  }

  async function handleSyncTurn(raw: MuseSyncTurnInput): Promise<void> {
    const parsed = v.safeParse(syncTurnSchema, raw)
    if (!parsed.success)
      return

    const auth = activeAuth
    const signal = streamController?.signal
    if (!auth || !signal || signal.aborted)
      return

    const characterId = resolveCharacterUuid(parsed.output.characterId)
    if (!characterId)
      return

    const content = parsed.output.content.slice(0, MAX_TURN_CONTENT_LENGTH)
    if (!content.trim())
      return

    const dedupeKey = `${parsed.output.role}:${parsed.output.turnId}`
    if (syncedTurns.has(dedupeKey))
      return

    const body = {
      character_id: characterId,
      source: 'airi' as const,
      role: parsed.output.role,
      content,
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (activeAuth !== auth || signal.aborted)
        return
      try {
        const response = await postJson(auth, '/v1/bridge/turns', body, signal)
        try {
          if (response.ok) {
            addBounded(syncedTurns, dedupeKey, MAX_SYNCED_TURNS)
            return
          }
          if (response.status >= 400 && response.status < 500)
            return
        }
        finally {
          await cancelResponseBody(response)
        }
      }
      catch {
        // Retry once on transient network errors without blocking the caller.
      }
      if (attempt === 0 && activeAuth === auth && !signal.aborted)
        await delayWithAbort(250, signal)
    }
  }

  const stopMetrodorosAuth = options.metrodoros?.subscribeBridgeAuth((state) => {
    const wasConnected = metrodorosConnected
    metrodorosConnected = state.connected
    cardBindings = new Map(state.cardBindings.map(item => [item.cardId, item.characterId.toLowerCase()]))
    if (state.connected) {
      if (!wasConnected)
        metrodorosAutoSuppressed = false
      let endpoint: string
      try {
        endpoint = validateBridgeEndpoint(state.endpoint)
      }
      catch {
        return
      }
      if (activeAuth?.source === 'explicit' || metrodorosAutoSuppressed)
        return
      if (activeAuth?.endpoint === endpoint && activeAuth.token === state.token) {
        scheduleHostStateSync()
        return
      }
      startStream({ endpoint, token: state.token, source: 'metrodoros' })
      return
    }

    metrodorosAutoSuppressed = false
    if (activeAuth?.source === 'metrodoros')
      stopStream(true)
  })

  function register(window: Window): void {
    if (cleanups.has(window.id))
      return
    const transport = createContext(options.ipcMain, window, { onlySameWindow: true })
    contexts.set(window.id, transport)
    const disposers = [
      defineInvokeHandler(transport.context, museBridgeCommand, handleCommand),
      defineInvokeHandler(transport.context, museBridgeSyncTurn, handleSyncTurn),
      defineInvokeHandler(transport.context, museBridgeRegisterHost, (rawInput) => {
        const parsed = v.safeParse(registerHostSchema, rawInput)
        if (!parsed.success)
          throw new Error('muse_bridge.command_invalid')
        if (parsed.output.active) {
          hostWindowId = window.id
          hasSeenActiveHost = true
          if (pendingAutoConnect && !startupAutoConnectCancelled && !disposed) {
            const auth = pendingAutoConnect
            pendingAutoConnect = undefined
            if (!activeAuth)
              startStream({ ...auth, source: 'explicit' })
          }
          return
        }
        releaseHostWindow(window.id)
      }),
    ]

    const onRenderProcessGone = () => {
      releaseHostWindow(window.id)
    }
    const cleanup = () => {
      if (!cleanups.delete(window.id))
        return
      contexts.delete(window.id)
      if (!window.isDestroyed?.())
        window.removeListener('closed', cleanup)
      if (window.webContents && !window.webContents.isDestroyed?.())
        window.webContents.removeListener('render-process-gone', onRenderProcessGone)
      releaseHostWindow(window.id)
      for (const dispose of disposers)
        dispose()
      transport.dispose()
    }
    window.webContents.on('render-process-gone', onRenderProcessGone)
    window.once('closed', cleanup)
    cleanups.set(window.id, cleanup)
  }

  const onWindow = (_event: Electron.Event, window: Window) => register(window)
  app.on('browser-window-created', onWindow)
  for (const window of BrowserWindow.getAllWindows())
    register(window)

  options.lifecycle.appHooks.onStop(async () => {
    disposed = true
    startupAutoConnectCancelled = true
    pendingAutoConnect = undefined
    app.removeListener('browser-window-created', onWindow)
    stopMetrodorosAuth?.()
    stopStream()
    for (const cleanup of Array.from(cleanups.values()))
      cleanup()
    contexts.clear()
    cleanups.clear()
  })

  try {
    const stored = v.safeParse(savedCredentialSchema, await credentials.read())
    if (!disposed && !startupAutoConnectCancelled && stored.success && stored.output.autoConnect) {
      const endpoint = validateBridgeEndpoint(stored.output.endpoint)
      if (hasSeenActiveHost) {
        if (!activeAuth)
          startStream({ endpoint, token: stored.output.token, source: 'explicit' })
      }
      else {
        pendingAutoConnect = { endpoint, token: stored.output.token }
      }
    }
  }
  catch {
    // Keep startup resilient when encrypted credentials are absent or unreadable.
  }

  return {
    snapshot: () => ({ ...snapshot }),
  }
}
