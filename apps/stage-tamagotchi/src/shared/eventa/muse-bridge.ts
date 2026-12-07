import type {
  MuseBridgeCommand,
  MuseBridgeSnapshot,
  MuseSpeakDelivery,
  MuseSpeakResult,
  MuseSyncTurnInput,
  MuseWindowShareInput,
  MuseWindowShareState,
  MuseWindowSourceSummary,
} from '@proj-airi/stage-ui/services/muse/contracts'

import { defineEventa, defineInvokeEventa } from '@moeru/eventa'

export const museBridgeCommand = defineInvokeEventa<MuseBridgeSnapshot, MuseBridgeCommand>('eventa:muse-bridge:command')
export const museBridgeSnapshot = defineEventa<MuseBridgeSnapshot>('eventa:muse-bridge:snapshot')
export const museBridgeSpeak = defineInvokeEventa<MuseSpeakResult, MuseSpeakDelivery>('eventa:muse-bridge:speak')
export const museBridgeStop = defineInvokeEventa<boolean, { allAssistantAudio?: boolean }>('eventa:muse-bridge:stop')
export const museBridgeSyncTurn = defineInvokeEventa<void, MuseSyncTurnInput>('eventa:muse-bridge:sync-turn')
export const museBridgeRegisterHost = defineInvokeEventa<void, { active: boolean }>('eventa:muse-bridge:host:register')

/** Lists `window:` sources only. The main process drops `screen:` sources and never sends thumbnails. */
export const museBridgeListWindows = defineInvokeEventa<MuseWindowSourceSummary[]>('eventa:muse-bridge:window-share:list')
export const museBridgeGetWindowShare = defineInvokeEventa<MuseWindowShareState>('eventa:muse-bridge:window-share:get')
/** Rejects any input that is not a `window:` source. The main process picks the window title itself. */
export const museBridgeSetWindowShare = defineInvokeEventa<MuseWindowShareState, MuseWindowShareInput>('eventa:muse-bridge:window-share:set')
export const museBridgeWindowShareState = defineEventa<MuseWindowShareState>('eventa:muse-bridge:window-share:state')
