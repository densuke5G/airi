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

/** Application window that the user can pick for Muse window sharing. Screens and thumbnails never appear here. */
export interface MuseWindowSourceSummary {
  sourceId: string
  name: string
}

/**
 * The window that Muse can capture on request. The main process owns this value.
 * `windowTitle` is the window name that the main process read from the OS, never a renderer value.
 */
export interface MuseWindowShareState {
  enabled: boolean
  sourceId: string | null
  windowTitle: string | null
}

/** Local user choice for Muse window sharing. Only a `window:` source can turn sharing on. */
export type MuseWindowShareInput
  = | { enabled: false }
    | { enabled: true, sourceId: string }

export type MuseBridgeCommand
  = | { kind: 'snapshot' | 'disconnect' }
    | { kind: 'connect', endpoint: string, token: string }
    | { kind: 'set-meeting-mute', enabled: boolean }
    | { kind: 'set-speech-state', speechState: MuseSpeechState, activeCharacterId?: string | null }

/** Transport installed in the renderer so Stage and stores stay Electron-independent. */
export interface MuseBridgeConnection {
  command: (command: MuseBridgeCommand) => Promise<MuseBridgeSnapshot>
  subscribe: (listener: (snapshot: MuseBridgeSnapshot) => void) => () => void
  syncTurn: (input: MuseSyncTurnInput) => Promise<void>
  registerSpeechHost: (
    speak: (delivery: MuseSpeakDelivery) => Promise<MuseSpeakResult>,
    stop: () => Promise<void>,
  ) => () => void
  listWindows: () => Promise<MuseWindowSourceSummary[]>
  getWindowShare: () => Promise<MuseWindowShareState>
  setWindowShare: (input: MuseWindowShareInput) => Promise<MuseWindowShareState>
  /** Receives every change of the shared window, including the reset after the window closes. */
  subscribeWindowShare: (listener: (state: MuseWindowShareState) => void) => () => void
}

export function emptyMuseBridgeSnapshot(): MuseBridgeSnapshot {
  return {
    connected: false,
    endpoint: null,
    meetingMuted: false,
    lastError: null,
  }
}

export function emptyMuseWindowShareState(): MuseWindowShareState {
  return {
    enabled: false,
    sourceId: null,
    windowTitle: null,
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
