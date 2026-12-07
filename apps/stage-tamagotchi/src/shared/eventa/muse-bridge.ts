import type {
  MuseBridgeCommand,
  MuseBridgeSnapshot,
  MuseSpeakDelivery,
  MuseSpeakResult,
  MuseSyncTurnInput,
} from '@proj-airi/stage-ui/services/muse/contracts'

import { defineEventa, defineInvokeEventa } from '@moeru/eventa'

export const museBridgeCommand = defineInvokeEventa<MuseBridgeSnapshot, MuseBridgeCommand>('eventa:muse-bridge:command')
export const museBridgeSnapshot = defineEventa<MuseBridgeSnapshot>('eventa:muse-bridge:snapshot')
export const museBridgeSpeak = defineInvokeEventa<MuseSpeakResult, MuseSpeakDelivery>('eventa:muse-bridge:speak')
export const museBridgeStop = defineInvokeEventa<boolean, { allAssistantAudio?: boolean }>('eventa:muse-bridge:stop')
export const museBridgeSyncTurn = defineInvokeEventa<void, MuseSyncTurnInput>('eventa:muse-bridge:sync-turn')
export const museBridgeRegisterHost = defineInvokeEventa<void, { active: boolean }>('eventa:muse-bridge:host:register')
