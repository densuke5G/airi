// @vitest-environment jsdom
import type { EventContext } from '@moeru/eventa'
import type { MuseSpeakDelivery, MuseWindowShareState } from '@proj-airi/stage-ui/services/muse/contracts'

import { createContext, defineInvoke, defineInvokeHandler } from '@moeru/eventa'
import { getOptionalMuseBridgeConnection } from '@proj-airi/stage-ui/services/muse/connection'
import { emptyMuseBridgeSnapshot, emptyMuseWindowShareState } from '@proj-airi/stage-ui/services/muse/contracts'
import { useSpeechOutputControlStore } from '@proj-airi/stage-ui/stores/speech-output-control'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it } from 'vitest'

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
import { zenoAuthorize, zenoCommand, zenoSnapshot, zenoSpeak, zenoStop, zenoTool } from '../../shared/eventa/zeno'
import { initializeMuseBridgeConnection } from './muse-bridge'
import { initializeZenoConnection } from './zeno'

type ElectronRendererContext = Parameters<typeof initializeMuseBridgeConnection>[0]
type ElectronRendererEmitOptions = ElectronRendererContext extends EventContext<undefined, infer O> ? O : never

let cleanups: Array<() => void> = []

afterEach(() => {
  for (const cleanup of cleanups)
    cleanup()
  cleanups = []
})

describe('renderer muse-bridge & zeno mute protection', () => {
  it('routes speak/stop/registerHost/syncTurn and preserves Zeno mute when Muse reconnects', async () => {
    setActivePinia(createPinia())
    const control = useSpeechOutputControlStore()
    const context = createContext<undefined, ElectronRendererEmitOptions>()

    let currentSnapshot = { ...emptyMuseBridgeSnapshot() }
    const syncedTurns: unknown[] = []
    const hostRegistrations: unknown[] = []

    defineInvokeHandler(context, museBridgeCommand, async (cmd) => {
      if (cmd.kind === 'set-meeting-mute')
        currentSnapshot = { ...currentSnapshot, meetingMuted: cmd.enabled }
      return { ...currentSnapshot }
    })
    defineInvokeHandler(context, museBridgeSyncTurn, async (input) => {
      syncedTurns.push(input)
    })
    defineInvokeHandler(context, museBridgeRegisterHost, async (input) => {
      hostRegistrations.push(input)
    })

    cleanups.push(initializeMuseBridgeConnection(context))
    await Promise.resolve()

    const connection = getOptionalMuseBridgeConnection()
    expect(connection).toBeDefined()

    // Simulate Zeno turning on meeting mute independently while Muse is still unmuted.
    control.setMeetingMuted(true)
    context.emit(museBridgeSnapshot, {
      ...emptyMuseBridgeSnapshot(),
      connected: true,
      endpoint: 'https://muse.example',
      meetingMuted: false,
    })
    expect(control.meetingMuted).toBe(true)

    const spokenDeliveries: MuseSpeakDelivery[] = []
    let stopCount = 0
    const unregisterHost = connection!.registerSpeechHost(
      async (target) => {
        spokenDeliveries.push(target)
        return { outcome: 'spoken' }
      },
      async () => {
        stopCount += 1
      },
    )
    await Promise.resolve()
    expect(hostRegistrations).toContainEqual({ active: true })

    const delivery: MuseSpeakDelivery = {
      deliveryId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      characterId: '11111111-1111-4111-8111-111111111111',
      kind: 'proactive',
      text: 'Hello',
      emotion: 'happy',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }

    await expect(defineInvoke(context, museBridgeSpeak)(delivery)).resolves.toEqual({ outcome: 'spoken' })
    expect(spokenDeliveries).toEqual([delivery])

    await expect(defineInvoke(context, museBridgeStop)({ allAssistantAudio: true })).resolves.toBe(true)
    expect(stopCount).toBe(1)

    await connection!.syncTurn({
      characterId: delivery.characterId,
      role: 'user',
      content: 'Hi',
      turnId: 'turn-1',
    })
    expect(syncedTurns).toEqual([{
      characterId: delivery.characterId,
      role: 'user',
      content: 'Hi',
      turnId: 'turn-1',
    }])

    unregisterHost()
    await Promise.resolve()
    expect(hostRegistrations).toContainEqual({ active: false })

    // Genuine main-process mute update still propagates across windows.
    context.emit(museBridgeSnapshot, {
      ...emptyMuseBridgeSnapshot(),
      connected: true,
      endpoint: 'https://muse.example',
      meetingMuted: true,
    })
    expect(control.meetingMuted).toBe(true)

    context.emit(museBridgeSnapshot, {
      ...emptyMuseBridgeSnapshot(),
      connected: true,
      endpoint: 'https://muse.example',
      meetingMuted: false,
    })
    expect(control.meetingMuted).toBe(false)
  })

  it('routes window share list, get, set, and pushed state through the connection', async () => {
    setActivePinia(createPinia())
    const context = createContext<undefined, ElectronRendererEmitOptions>()
    const setRequests: unknown[] = []
    const sharedState: MuseWindowShareState = { enabled: true, sourceId: 'window:1:0', windowTitle: 'Notepad' }

    defineInvokeHandler(context, museBridgeCommand, async () => ({ ...emptyMuseBridgeSnapshot() }))
    defineInvokeHandler(context, museBridgeSyncTurn, async () => undefined)
    defineInvokeHandler(context, museBridgeRegisterHost, async () => undefined)
    defineInvokeHandler(context, museBridgeListWindows, async () => [{ sourceId: 'window:1:0', name: 'Notepad' }])
    defineInvokeHandler(context, museBridgeGetWindowShare, async () => emptyMuseWindowShareState())
    defineInvokeHandler(context, museBridgeSetWindowShare, async (input) => {
      setRequests.push(input)
      return input.enabled ? sharedState : emptyMuseWindowShareState()
    })

    cleanups.push(initializeMuseBridgeConnection(context))
    const connection = getOptionalMuseBridgeConnection()!

    await expect(connection.listWindows()).resolves.toEqual([{ sourceId: 'window:1:0', name: 'Notepad' }])
    await expect(connection.getWindowShare()).resolves.toEqual(emptyMuseWindowShareState())
    await expect(connection.setWindowShare({ enabled: true, sourceId: 'window:1:0' })).resolves.toEqual(sharedState)
    await expect(connection.setWindowShare({ enabled: false })).resolves.toEqual(emptyMuseWindowShareState())
    expect(setRequests).toEqual([{ enabled: true, sourceId: 'window:1:0' }, { enabled: false }])

    const received: MuseWindowShareState[] = []
    const unsubscribe = connection.subscribeWindowShare(state => received.push(state))
    context.emit(museBridgeWindowShareState, sharedState)
    context.emit(museBridgeWindowShareState, emptyMuseWindowShareState())
    unsubscribe()
    context.emit(museBridgeWindowShareState, sharedState)
    expect(received).toEqual([sharedState, emptyMuseWindowShareState()])
  })

  it('does not let disconnected Zeno snapshots or null mute overwrite standalone AIRI meetingMuted', async () => {
    setActivePinia(createPinia())
    const control = useSpeechOutputControlStore()
    control.setMeetingMuted(true)

    const context = createContext<undefined, ElectronRendererEmitOptions>()
    defineInvokeHandler(context, zenoCommand, async () => ({
      connected: false,
      endpoint: 'http://127.0.0.1:47841',
      paired: false,
      error: null,
      mute: null,
      notifications: [],
    }))
    defineInvokeHandler(context, zenoTool, async () => undefined)
    defineInvokeHandler(context, zenoAuthorize, async () => true)
    defineInvokeHandler(context, zenoSpeak, async () => 'suppressed')
    defineInvokeHandler(context, zenoStop, async () => true)

    cleanups.push(initializeZenoConnection(context))
    await Promise.resolve()
    await Promise.resolve()

    expect(control.meetingMuted).toBe(true)

    // Disconnected snapshot even with stale mute object must not reset AIRI mute.
    context.emit(zenoSnapshot, {
      connected: false,
      endpoint: 'http://127.0.0.1:47841',
      paired: false,
      error: null,
      mute: { enabled: false, local_inhibited: false, until: null, updated_at: '2026-12-07T00:00:00.000Z', revision: 0, synchronized: true },
      notifications: [],
    })
    expect(control.meetingMuted).toBe(true)

    // Connected snapshot with valid non-null mute still synchronizes cleanly.
    context.emit(zenoSnapshot, {
      connected: true,
      endpoint: 'http://127.0.0.1:47841',
      paired: true,
      error: null,
      mute: { enabled: false, local_inhibited: false, until: null, updated_at: '2026-12-07T00:00:00.000Z', revision: 0, synchronized: true },
      notifications: [],
    })
    expect(control.meetingMuted).toBe(false)
  })

  it('ignores stale initial snapshot RPC if museBridgeSnapshot event or set-meeting-mute ran first', async () => {
    for (const trigger of ['snapshot-event', 'set-meeting-mute-command'] as const) {
      setActivePinia(createPinia())
      const control = useSpeechOutputControlStore()
      const context = createContext<undefined, ElectronRendererEmitOptions>()

      let resolveInitialSnapshot: ((snapshot: ReturnType<typeof emptyMuseBridgeSnapshot>) => void) | undefined
      defineInvokeHandler(context, museBridgeCommand, async (cmd) => {
        if (cmd.kind === 'snapshot') {
          return await new Promise<ReturnType<typeof emptyMuseBridgeSnapshot>>((resolve) => {
            resolveInitialSnapshot = resolve
          })
        }
        return {
          ...emptyMuseBridgeSnapshot(),
          meetingMuted: cmd.kind === 'set-meeting-mute' ? cmd.enabled : false,
        }
      })
      defineInvokeHandler(context, museBridgeSyncTurn, async () => undefined)
      defineInvokeHandler(context, museBridgeRegisterHost, async () => undefined)

      const dispose = initializeMuseBridgeConnection(context)
      cleanups.push(dispose)
      const connection = getOptionalMuseBridgeConnection()!

      if (trigger === 'snapshot-event') {
        context.emit(museBridgeSnapshot, {
          ...emptyMuseBridgeSnapshot(),
          connected: true,
          meetingMuted: true,
        })
        expect(control.meetingMuted).toBe(true)
        context.emit(museBridgeSnapshot, {
          ...emptyMuseBridgeSnapshot(),
          connected: true,
          meetingMuted: false,
        })
        expect(control.meetingMuted).toBe(false)
      }
      else {
        control.setMeetingMuted(false)
        await connection.command({ kind: 'set-meeting-mute', enabled: false })
        expect(control.meetingMuted).toBe(false)
      }

      resolveInitialSnapshot?.({
        ...emptyMuseBridgeSnapshot(),
        connected: true,
        meetingMuted: true,
      })
      await Promise.resolve()
      await Promise.resolve()

      expect(control.meetingMuted).toBe(false)
      dispose()
    }
  })
})
