import type { EmotionPayload } from '../../constants/emotions'
import type { ChatHistoryItem } from '../../types/chat'
import type { MuseSpeakDelivery, MuseSpeakEmotion, MuseSpeakOutcome, MuseSpeakResult } from './contracts'

import { ContextUpdateStrategy } from '@proj-airi/server-sdk'

import { Emotion } from '../../constants/emotions'

export const MUSE_BUSY_WAIT_TIMEOUT_MS = 15_000
const DEFAULT_BUSY_POLL_INTERVAL_MS = 100

/** Maps Metrodoros bridge emotions into Stage renderer emotion payloads. */
export function mapBridgeEmotionToStageEmotion(emotion: MuseSpeakEmotion): EmotionPayload | undefined {
  switch (emotion) {
    case 'happy':
      return { name: Emotion.Happy, intensity: 1 }
    case 'sad':
      return { name: Emotion.Sad, intensity: 1 }
    case 'angry':
      return { name: Emotion.Angry, intensity: 1 }
    case 'surprised':
      return { name: Emotion.Surprise, intensity: 1 }
    case 'think':
      return { name: Emotion.Think, intensity: 1 }
    case 'awkward':
      return { name: Emotion.Awkward, intensity: 1 }
    case 'neutral':
      return { name: Emotion.Neutral, intensity: 1 }
    default:
      return undefined
  }
}

/** Creates an assistant transcript message representing a direct Muse bridge delivery. */
export function createMuseDeliveryMessage(delivery: MuseSpeakDelivery, createdAt = Date.now()): ChatHistoryItem {
  return {
    id: `muse:${delivery.deliveryId}`,
    role: 'assistant',
    content: delivery.text,
    slices: [{ type: 'text', text: delivery.text }],
    tool_results: [],
    createdAt,
    context: {
      id: `muse:${delivery.deliveryId}`,
      contextId: 'context:muse-delivery',
      strategy: ContextUpdateStrategy.ReplaceSelf,
      metadata: { source: { id: 'muse_delivery' } },
      text: JSON.stringify({
        origin: 'muse_delivery',
        deliveryId: delivery.deliveryId,
        characterId: delivery.characterId,
        kind: delivery.kind,
        emotion: delivery.emotion,
      }),
      createdAt,
    },
  }
}

export interface MuseSpeechHostAdapter {
  isMuted: () => boolean
  isBusy: () => boolean
  subscribeAvailability?: (listener: () => void) => () => void
  applyEmotion: (emotion: EmotionPayload) => void
  appendChatMessage: (message: ChatHistoryItem) => Promise<void> | void
  isTtsAvailable: () => boolean
  speak: (delivery: MuseSpeakDelivery, signal: AbortSignal) => Promise<MuseSpeakOutcome>
}

export interface SpeakMuseDeliveryOptions {
  signal?: AbortSignal
  maxBusyWaitMs?: number
  pollIntervalMs?: number
  now?: () => number
}

type BusyWaitStatus = 'ready' | 'muted' | 'expired' | 'suppressed'

function isMutedAbort(signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted && signal.reason === 'muted')
}

function isNonMuteAbort(signal?: AbortSignal, muted = false): boolean {
  if (!signal?.aborted)
    return false
  if (signal.reason === 'muted')
    return false
  // When muted, a default AbortError falls back to text-only presentation instead of suppressing.
  if (muted && (signal.reason === undefined || (signal.reason instanceof DOMException && signal.reason.name === 'AbortError')))
    return false
  return true
}

function waitForAvailability(
  host: MuseSpeechHostAdapter,
  expiresAtMs: number,
  maxBusyWaitMs: number,
  pollIntervalMs: number,
  now: () => number,
  signal?: AbortSignal,
): Promise<BusyWaitStatus> {
  const initialMuted = host.isMuted() || isMutedAbort(signal)
  if (isNonMuteAbort(signal, initialMuted))
    return Promise.resolve('suppressed')
  if (initialMuted)
    return Promise.resolve('muted')

  const remainingToExpiryMs = expiresAtMs - now()
  if (remainingToExpiryMs <= 0)
    return Promise.resolve('expired')

  if (!host.isBusy())
    return Promise.resolve('ready')

  return new Promise<BusyWaitStatus>((resolve) => {
    let settled = false
    let unsubscribe: (() => void) | undefined
    let pollTimer: ReturnType<typeof setInterval> | undefined
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined
    let cleanupAbort: (() => void) | undefined

    const finish = (status: BusyWaitStatus) => {
      if (settled)
        return
      settled = true
      unsubscribe?.()
      if (pollTimer)
        clearInterval(pollTimer)
      if (deadlineTimer)
        clearTimeout(deadlineTimer)
      cleanupAbort?.()
      resolve(status)
    }

    const evaluate = () => {
      const currentMuted = host.isMuted() || isMutedAbort(signal)
      if (isNonMuteAbort(signal, currentMuted)) {
        finish('suppressed')
        return
      }
      if (currentMuted) {
        finish('muted')
        return
      }
      if (now() >= expiresAtMs) {
        finish('expired')
        return
      }
      if (!host.isBusy())
        finish('ready')
    }

    const onAbort = () => {
      const currentMuted = host.isMuted() || isMutedAbort(signal)
      finish(isNonMuteAbort(signal, currentMuted) ? 'suppressed' : 'muted')
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    cleanupAbort = () => signal?.removeEventListener('abort', onAbort)

    if (host.subscribeAvailability)
      unsubscribe = host.subscribeAvailability(evaluate)
    else
      pollTimer = setInterval(evaluate, pollIntervalMs)

    // Evaluate immediately after subscribing so synchronous state transitions are not missed.
    evaluate()
    if (settled)
      return

    const currentRemainingExpiry = Math.max(0, expiresAtMs - now())
    if (currentRemainingExpiry <= maxBusyWaitMs) {
      deadlineTimer = setTimeout(finish, currentRemainingExpiry, 'expired')
    }
    else {
      deadlineTimer = setTimeout(finish, maxBusyWaitMs, 'suppressed')
    }
  })
}

async function presentTextOnly(delivery: MuseSpeakDelivery, host: MuseSpeechHostAdapter, now: () => number): Promise<MuseSpeakResult> {
  const emotion = mapBridgeEmotionToStageEmotion(delivery.emotion)
  if (emotion)
    host.applyEmotion(emotion)
  await host.appendChatMessage(createMuseDeliveryMessage(delivery, now()))
  return { outcome: 'displayed_only' }
}

/**
 * Executes a direct Muse bridge speech delivery without calling an LLM provider.
 * Applies expression and transcript updates, waits briefly for idle audio slots, and synthesizes via Stage TTS.
 */
export async function speakMuseDelivery(
  delivery: MuseSpeakDelivery,
  host: MuseSpeechHostAdapter,
  options?: SpeakMuseDeliveryOptions,
): Promise<MuseSpeakResult> {
  const now = options?.now ?? Date.now
  const signal = options?.signal
  const maxBusyWaitMs = options?.maxBusyWaitMs ?? MUSE_BUSY_WAIT_TIMEOUT_MS
  const pollIntervalMs = options?.pollIntervalMs ?? DEFAULT_BUSY_POLL_INTERVAL_MS

  const initialMuted = host.isMuted() || isMutedAbort(signal)
  if (isNonMuteAbort(signal, initialMuted))
    return { outcome: 'suppressed' }

  const expiresAtMs = Date.parse(delivery.expiresAt)
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= now())
    return { outcome: 'expired' }

  if (initialMuted)
    return await presentTextOnly(delivery, host, now)

  if (host.isBusy()) {
    const waitResult = await waitForAvailability(host, expiresAtMs, maxBusyWaitMs, pollIntervalMs, now, signal)
    if (waitResult === 'expired')
      return { outcome: 'expired' }
    if (waitResult === 'suppressed')
      return { outcome: 'suppressed' }
    if (waitResult === 'muted')
      return await presentTextOnly(delivery, host, now)
  }

  const postWaitMuted = host.isMuted() || isMutedAbort(signal)
  if (isNonMuteAbort(signal, postWaitMuted))
    return { outcome: 'suppressed' }

  if (expiresAtMs <= now())
    return { outcome: 'expired' }

  if (postWaitMuted)
    return await presentTextOnly(delivery, host, now)

  const emotion = mapBridgeEmotionToStageEmotion(delivery.emotion)
  if (emotion)
    host.applyEmotion(emotion)
  await host.appendChatMessage(createMuseDeliveryMessage(delivery, now()))

  const postAppendMuted = host.isMuted() || isMutedAbort(signal)
  if (isNonMuteAbort(signal, postAppendMuted))
    return { outcome: 'suppressed' }

  if (postAppendMuted || !host.isTtsAvailable())
    return { outcome: 'displayed_only' }

  const ttsController = new AbortController()
  const onExternalAbort = () => ttsController.abort(signal?.reason)
  signal?.addEventListener('abort', onExternalAbort, { once: true })

  try {
    const outcome = await host.speak(delivery, ttsController.signal)
    return { outcome }
  }
  finally {
    signal?.removeEventListener('abort', onExternalAbort)
  }
}
