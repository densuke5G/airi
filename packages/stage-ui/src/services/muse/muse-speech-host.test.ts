import type { EmotionPayload } from '../../constants/emotions'
import type { ChatHistoryItem } from '../../types/chat'
import type { MuseSpeakDelivery, MuseSpeakEmotion } from './contracts'
import type { MuseSpeechHostAdapter } from './muse-speech-host'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { Emotion } from '../../constants/emotions'
import { resolveMuseCharacterId } from './contracts'
import {
  createMuseDeliveryMessage,
  mapBridgeEmotionToStageEmotion,
  MUSE_BUSY_WAIT_TIMEOUT_MS,
  speakMuseDelivery,
} from './muse-speech-host'

function createDelivery(overrides: Partial<MuseSpeakDelivery> = {}): MuseSpeakDelivery {
  return {
    deliveryId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    characterId: '11111111-1111-4111-8111-111111111111',
    kind: 'proactive',
    text: 'Ready for a short break?',
    emotion: 'happy',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    ...overrides,
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('speakMuseDelivery', () => {
  it('returns expired immediately for invalid or past timestamps without UI updates or TTS', async () => {
    const applyEmotion = vi.fn()
    const appendChatMessage = vi.fn()
    const speak = vi.fn()

    const host: MuseSpeechHostAdapter = {
      isMuted: () => false,
      isBusy: () => false,
      applyEmotion,
      appendChatMessage,
      isTtsAvailable: () => true,
      speak,
    }

    const pastResult = await speakMuseDelivery(
      createDelivery({ expiresAt: new Date(Date.now() - 1000).toISOString() }),
      host,
    )
    const invalidResult = await speakMuseDelivery(
      createDelivery({ expiresAt: 'invalid-date' }),
      host,
    )

    expect(pastResult).toEqual({ outcome: 'expired' })
    expect(invalidResult).toEqual({ outcome: 'expired' })
    expect(applyEmotion).not.toHaveBeenCalled()
    expect(appendChatMessage).not.toHaveBeenCalled()
    expect(speak).not.toHaveBeenCalled()
  })

  it('displays text and emotion without calling TTS when speech is muted', async () => {
    const emotions: EmotionPayload[] = []
    const messages: ChatHistoryItem[] = []
    const speak = vi.fn()

    const host: MuseSpeechHostAdapter = {
      isMuted: () => true,
      isBusy: () => false,
      applyEmotion: emotion => emotions.push(emotion),
      appendChatMessage: (message) => { messages.push(message) },
      isTtsAvailable: () => true,
      speak,
    }

    const delivery = createDelivery({ emotion: 'surprised', text: 'Watch this!' })
    const result = await speakMuseDelivery(delivery, host)

    expect(result).toEqual({ outcome: 'displayed_only' })
    expect(emotions).toEqual([{ name: Emotion.Surprise, intensity: 1 }])
    expect(messages).toHaveLength(1)
    expect(messages[0].id).toBe(`muse:${delivery.deliveryId}`)
    expect(messages[0].content).toBe('Watch this!')
    expect(messages[0].context?.metadata?.source).toEqual({ id: 'muse_delivery' })
    expect(speak).not.toHaveBeenCalled()
  })

  it('waits during busy state and speaks once host becomes idle before 15 seconds', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-07T00:00:00.000Z'))

    let busy = true
    const listeners = new Set<() => void>()
    const emotions: EmotionPayload[] = []
    const messages: ChatHistoryItem[] = []
    const speak = vi.fn(async () => 'spoken' as const)

    const host: MuseSpeechHostAdapter = {
      isMuted: () => false,
      isBusy: () => busy,
      subscribeAvailability: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      applyEmotion: emotion => emotions.push(emotion),
      appendChatMessage: (message) => { messages.push(message) },
      isTtsAvailable: () => true,
      speak,
    }

    const promise = speakMuseDelivery(
      createDelivery({
        emotion: 'think',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
      host,
    )

    await vi.advanceTimersByTimeAsync(2000)
    expect(speak).not.toHaveBeenCalled()

    busy = false
    for (const listener of listeners)
      listener()

    await expect(promise).resolves.toEqual({ outcome: 'spoken' })
    expect(emotions).toEqual([{ name: Emotion.Think, intensity: 1 }])
    expect(messages).toHaveLength(1)
    expect(speak).toHaveBeenCalledTimes(1)
  })

  it('suppresses when busy persists beyond 15 seconds and expires when deadline passes first', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-07T00:00:00.000Z'))

    const speak = vi.fn(async () => 'spoken' as const)
    const appendChatMessage = vi.fn()
    const host: MuseSpeechHostAdapter = {
      isMuted: () => false,
      isBusy: () => true,
      applyEmotion: vi.fn(),
      appendChatMessage,
      isTtsAvailable: () => true,
      speak,
    }

    const timeoutPromise = speakMuseDelivery(
      createDelivery({ expiresAt: new Date(Date.now() + 60_000).toISOString() }),
      host,
    )
    await vi.advanceTimersByTimeAsync(MUSE_BUSY_WAIT_TIMEOUT_MS)
    await expect(timeoutPromise).resolves.toEqual({ outcome: 'suppressed' })

    const expiryPromise = speakMuseDelivery(
      createDelivery({ expiresAt: new Date(Date.now() + 3000).toISOString() }),
      host,
    )
    await vi.advanceTimersByTimeAsync(3000)
    await expect(expiryPromise).resolves.toEqual({ outcome: 'expired' })

    expect(speak).not.toHaveBeenCalled()
    expect(appendChatMessage).not.toHaveBeenCalled()
  })

  it('switches to displayed_only if muted during busy wait or if TTS is unavailable', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-07T00:00:00.000Z'))

    let busy = true
    let muted = false
    const listeners = new Set<() => void>()
    const messages: ChatHistoryItem[] = []
    const speak = vi.fn(async () => 'spoken' as const)

    const host: MuseSpeechHostAdapter = {
      isMuted: () => muted,
      isBusy: () => busy,
      subscribeAvailability: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      applyEmotion: vi.fn(),
      appendChatMessage: (message) => { messages.push(message) },
      isTtsAvailable: () => false,
      speak,
    }

    const waitMutedPromise = speakMuseDelivery(
      createDelivery({ expiresAt: new Date(Date.now() + 60_000).toISOString() }),
      host,
    )
    muted = true
    for (const listener of listeners)
      listener()

    await expect(waitMutedPromise).resolves.toEqual({ outcome: 'displayed_only' })
    expect(messages).toHaveLength(1)

    muted = false
    busy = false
    await expect(speakMuseDelivery(createDelivery(), host)).resolves.toEqual({ outcome: 'displayed_only' })
    expect(speak).not.toHaveBeenCalled()
  })

  it('aborts speech cleanly and propagates suppressed outcome when cancelled externally', async () => {
    const controller = new AbortController()
    let seenAbortSignal: AbortSignal | undefined

    const host: MuseSpeechHostAdapter = {
      isMuted: () => false,
      isBusy: () => false,
      applyEmotion: vi.fn(),
      appendChatMessage: vi.fn(),
      isTtsAvailable: () => true,
      speak: (_delivery, signal) => new Promise((resolve) => {
        seenAbortSignal = signal
        signal.addEventListener('abort', () => resolve('suppressed'), { once: true })
      }),
    }

    const promise = speakMuseDelivery(createDelivery(), host, { signal: controller.signal })
    await vi.waitFor(() => expect(seenAbortSignal).toBeDefined())
    controller.abort()

    await expect(promise).resolves.toEqual({ outcome: 'suppressed' })
    expect(seenAbortSignal?.aborted).toBe(true)
  })

  it('maps all Metrodoros bridge emotions and creates structured delivery messages', () => {
    const expected: Record<MuseSpeakEmotion, Emotion> = {
      neutral: Emotion.Neutral,
      happy: Emotion.Happy,
      sad: Emotion.Sad,
      angry: Emotion.Angry,
      surprised: Emotion.Surprise,
      think: Emotion.Think,
      awkward: Emotion.Awkward,
    }

    for (const [wireEmotion, stageEmotion] of Object.entries(expected) as Array<[MuseSpeakEmotion, Emotion]>) {
      expect(mapBridgeEmotionToStageEmotion(wireEmotion)).toEqual({ name: stageEmotion, intensity: 1 })
    }

    const delivery = createDelivery()
    const item = createMuseDeliveryMessage(delivery, 12345)
    expect(item.id).toBe(`muse:${delivery.deliveryId}`)
    expect(item.createdAt).toBe(12345)
    expect(item.context?.contextId).toBe('context:muse-delivery')
  })

  it('transitions waiting deliveries to displayed_only when muted even if wait signal aborts for mute or generic abort', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-07T00:00:00.000Z'))

    for (const abortKind of ['explicit-mute-reason', 'bare-abort-while-muted'] as const) {
      let muted = false
      const controller = new AbortController()
      const messages: ChatHistoryItem[] = []
      const emotions: EmotionPayload[] = []
      const speak = vi.fn(async () => 'spoken' as const)

      const host: MuseSpeechHostAdapter = {
        isMuted: () => muted,
        isBusy: () => true,
        applyEmotion: emotion => emotions.push(emotion),
        appendChatMessage: (message) => { messages.push(message) },
        isTtsAvailable: () => true,
        speak,
      }

      const promise = speakMuseDelivery(
        createDelivery({ emotion: 'happy', text: 'Muted during busy wait' }),
        host,
        { signal: controller.signal },
      )

      if (abortKind === 'explicit-mute-reason') {
        muted = true
        controller.abort('muted')
      }
      else {
        muted = true
        controller.abort()
      }

      await expect(promise).resolves.toEqual({ outcome: 'displayed_only' })
      expect(messages).toHaveLength(1)
      expect(messages[0].content).toBe('Muted during busy wait')
      expect(emotions).toEqual([{ name: Emotion.Happy, intensity: 1 }])
      expect(speak).not.toHaveBeenCalled()
    }
  })

  it('stops active playback as suppressed on mute abort and suppresses non-mute aborts even when muted', async () => {
    const activeMuteController = new AbortController()
    let activeTtsSignal: AbortSignal | undefined
    const activeMessages: ChatHistoryItem[] = []

    const activeHost: MuseSpeechHostAdapter = {
      isMuted: () => false,
      isBusy: () => false,
      applyEmotion: vi.fn(),
      appendChatMessage: (message) => { activeMessages.push(message) },
      isTtsAvailable: () => true,
      speak: (_delivery, signal) => new Promise((resolve) => {
        activeTtsSignal = signal
        signal.addEventListener('abort', () => resolve('suppressed'), { once: true })
      }),
    }

    const activePromise = speakMuseDelivery(createDelivery(), activeHost, { signal: activeMuteController.signal })
    await vi.waitFor(() => expect(activeTtsSignal).toBeDefined())
    activeMuteController.abort('muted')
    await expect(activePromise).resolves.toEqual({ outcome: 'suppressed' })
    expect(activeTtsSignal?.aborted).toBe(true)
    expect(activeMessages).toHaveLength(1)

    const unmountController = new AbortController()
    unmountController.abort('unmount')
    const skippedMessages: ChatHistoryItem[] = []
    const mutedHost: MuseSpeechHostAdapter = {
      isMuted: () => true,
      isBusy: () => false,
      applyEmotion: vi.fn(),
      appendChatMessage: (message) => { skippedMessages.push(message) },
      isTtsAvailable: () => true,
      speak: vi.fn(async () => 'spoken' as const),
    }

    await expect(speakMuseDelivery(createDelivery(), mutedHost, { signal: unmountController.signal })).resolves.toEqual({ outcome: 'suppressed' })
    expect(skippedMessages).toHaveLength(0)
  })

  it('resolves characterId from cardBindings with raw cardId fallback', () => {
    const bindings = [{ cardId: 'card-1', characterId: '11111111-1111-4111-8111-111111111111' }]
    expect(resolveMuseCharacterId('card-1', bindings)).toBe('11111111-1111-4111-8111-111111111111')
    expect(resolveMuseCharacterId('card-unbound', bindings)).toBe('card-unbound')
    expect(resolveMuseCharacterId(undefined, bindings)).toBeNull()
    expect(resolveMuseCharacterId('', bindings)).toBeNull()
  })
})
