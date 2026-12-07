export type MuseSpeakKind = 'proactive' | 'reminder' | 'timer' | 'reply'

export type MuseSpeakEmotion = 'neutral' | 'happy' | 'sad' | 'angry' | 'surprised' | 'think' | 'awkward'

export type MuseSpeakOutcome = 'spoken' | 'displayed_only' | 'suppressed' | 'expired'

export type MuseSpeechState = 'idle' | 'busy' | 'unknown'

export type MuseTurnRole = 'user' | 'assistant'

/** Direct-speech delivery forwarded from Metrodoros SSE to the active Stage host. */
export interface MuseSpeakDelivery {
  deliveryId: string
  characterId: string
  kind: MuseSpeakKind
  text: string
  emotion: MuseSpeakEmotion
  expiresAt: string
}

export interface MuseSpeakResult {
  outcome: MuseSpeakOutcome
}

/** Completed local chat turn mirrored to Metrodoros `/v1/bridge/turns`. */
export interface MuseSyncTurnInput {
  characterId: string
  role: MuseTurnRole
  content: string
  turnId: string
}

/** Public bridge status shared with renderers. Never contains tokens or conversation text. */
export interface MuseBridgeSnapshot {
  connected: boolean
  endpoint: string | null
  meetingMuted: boolean
  lastError: string | null
}

export type MuseBridgeCommand
  = | { kind: 'snapshot' | 'disconnect' }
    | { kind: 'connect', endpoint: string, token: string }
    | { kind: 'set-meeting-mute', enabled: boolean }
    | { kind: 'set-speech-state', speechState: MuseSpeechState, activeCharacterId?: string | null, sharedWindowTitle?: string | null }

/** Transport installed in the renderer so Stage and stores stay Electron-independent. */
export interface MuseBridgeConnection {
  command: (command: MuseBridgeCommand) => Promise<MuseBridgeSnapshot>
  subscribe: (listener: (snapshot: MuseBridgeSnapshot) => void) => () => void
  syncTurn: (input: MuseSyncTurnInput) => Promise<void>
  registerSpeechHost: (
    speak: (delivery: MuseSpeakDelivery) => Promise<MuseSpeakResult>,
    stop: () => Promise<void>,
  ) => () => void
}

export function emptyMuseBridgeSnapshot(): MuseBridgeSnapshot {
  return {
    connected: false,
    endpoint: null,
    meetingMuted: false,
    lastError: null,
  }
}

/**
 * Resolves the Metrodoros character ID bound to a card, falling back to the raw card ID.
 */
export function resolveMuseCharacterId(
  cardId: string | null | undefined,
  cardBindings?: readonly { cardId: string, characterId: string }[],
): string | null {
  if (!cardId)
    return null
  const bound = cardBindings?.find(binding => binding.cardId === cardId)?.characterId?.trim()
  return bound || cardId
}
