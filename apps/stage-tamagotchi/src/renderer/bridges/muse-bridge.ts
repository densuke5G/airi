import type { createContext } from '@moeru/eventa/adapters/electron/renderer'
import type { MuseSpeakDelivery, MuseSpeakResult } from '@proj-airi/stage-ui/services/muse/contracts'

import { defineInvoke, defineInvokeHandler } from '@moeru/eventa'
import { installMuseBridgeConnection } from '@proj-airi/stage-ui/services/muse/connection'
import { useSpeechOutputControlStore } from '@proj-airi/stage-ui/stores/speech-output-control'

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
} from '../../shared/eventa/muse-bridge'

/** Connects the renderer to the main-process Muse bridge without exposing credentials. */
export function initializeMuseBridgeConnection(context: ReturnType<typeof createContext>['context']): () => void {
  let speak: ((delivery: MuseSpeakDelivery) => Promise<MuseSpeakResult>) | undefined
  let stop: (() => Promise<void>) | undefined
  let lastObservedMeetingMute = false
  let snapshotEpoch = 0
  let disposed = false

  const control = useSpeechOutputControlStore()
  const invokeCommand = defineInvoke(context, museBridgeCommand)
  const registerHost = defineInvoke(context, museBridgeRegisterHost)

  const initialEpoch = snapshotEpoch
  void invokeCommand({ kind: 'snapshot' }).then((snapshot) => {
    if (disposed || snapshotEpoch !== initialEpoch)
      return
    lastObservedMeetingMute = snapshot.meetingMuted
    if (snapshot.meetingMuted)
      control.setMeetingMuted(true)
  }).catch(() => undefined)

  const cleanups = [
    defineInvokeHandler(context, museBridgeSpeak, delivery => speak ? speak(delivery) : Promise.resolve({ outcome: 'suppressed' })),
    defineInvokeHandler(context, museBridgeStop, async (request) => {
      if (request.allAssistantAudio)
        control.requestStopSpeaking('muted')
      await stop?.()
      return true
    }),
    context.on(museBridgeSnapshot, (event) => {
      if (!event.body)
        return
      snapshotEpoch += 1
      if (event.body.meetingMuted !== lastObservedMeetingMute) {
        lastObservedMeetingMute = event.body.meetingMuted
        control.setMeetingMuted(event.body.meetingMuted)
      }
    }),
  ]

  const uninstall = installMuseBridgeConnection({
    command: async (command) => {
      if (command.kind === 'set-meeting-mute') {
        snapshotEpoch += 1
        lastObservedMeetingMute = command.enabled
      }
      return await invokeCommand(command)
    },
    syncTurn: defineInvoke(context, museBridgeSyncTurn),
    subscribe: listener => context.on(museBridgeSnapshot, (event) => {
      if (event.body)
        listener(event.body)
    }),
    listWindows: defineInvoke(context, museBridgeListWindows),
    getWindowShare: defineInvoke(context, museBridgeGetWindowShare),
    setWindowShare: defineInvoke(context, museBridgeSetWindowShare),
    subscribeWindowShare: listener => context.on(museBridgeWindowShareState, (event) => {
      if (event.body)
        listener(event.body)
    }),
    registerSpeechHost: (speakHandler, stopHandler) => {
      speak = speakHandler
      stop = stopHandler
      void registerHost({ active: true }).catch(() => undefined)
      return () => {
        speak = undefined
        stop = undefined
        void registerHost({ active: false }).catch(() => undefined)
      }
    },
  })

  return () => {
    disposed = true
    uninstall()
    for (const dispose of cleanups)
      dispose()
  }
}
