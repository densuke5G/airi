// @vitest-environment jsdom
import type { ZenoCommand, ZenoSnapshot } from '@proj-airi/stage-ui/services/zeno/contracts'

import type { ControlsIslandPlacement } from './use-controls-island-placement'

import { installMuseBridgeConnection } from '@proj-airi/stage-ui/services/muse/connection'
import { emptyMuseBridgeSnapshot, emptyMuseWindowShareState } from '@proj-airi/stage-ui/services/muse/contracts'
import { installZenoConnection } from '@proj-airi/stage-ui/services/zeno/connection'
import { useSpeechOutputControlStore } from '@proj-airi/stage-ui/stores/speech-output-control'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'

import ControlsIslandMeetingMute from './controls-island-meeting-mute.vue'

import { controlsIslandPlacementKey } from './use-controls-island-placement'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key,
  }),
}))

let cleanupApp: (() => void) | undefined
let cleanupBridge: (() => void) | undefined
let cleanupZeno: (() => void) | undefined

afterEach(() => {
  cleanupApp?.()
  cleanupApp = undefined
  cleanupBridge?.()
  cleanupBridge = undefined
  cleanupZeno?.()
  cleanupZeno = undefined
})

function mountMeetingMute() {
  const pinia = createPinia()
  setActivePinia(pinia)
  const host = document.createElement('div')
  document.body.appendChild(host)

  const app = createApp({
    render: () => h(ControlsIslandMeetingMute, {
      buttonStyle: 'base-btn',
      iconClass: 'size-5',
    }),
  })
  const placement: ControlsIslandPlacement = {
    dock: ref('bottom-right'),
    isLeft: ref(false),
    isTop: ref(false),
    motionPhase: ref('idle'),
  }
  app.provide(controlsIslandPlacementKey, placement)
  app.use(pinia)
  app.mount(host)

  cleanupApp = () => {
    app.unmount()
    host.remove()
  }

  return {
    host,
    store: useSpeechOutputControlStore(pinia),
  }
}

describe('controls-island-meeting-mute', () => {
  it('toggles meeting mute independently of Zeno, requests stop-speaking, and syncs Muse bridge when connected', async () => {
    const command = vi.fn(async (cmd: { kind: string, enabled?: boolean }) => ({
      ...emptyMuseBridgeSnapshot(),
      meetingMuted: cmd.kind === 'set-meeting-mute' ? Boolean(cmd.enabled) : false,
    }))
    cleanupBridge = installMuseBridgeConnection({
      command,
      subscribe: () => () => undefined,
      syncTurn: async () => undefined,
      registerSpeechHost: () => () => undefined,
      listWindows: async () => [],
      getWindowShare: async () => emptyMuseWindowShareState(),
      setWindowShare: async () => emptyMuseWindowShareState(),
      subscribeWindowShare: () => () => undefined,
    })

    const { host, store } = mountMeetingMute()
    await nextTick()

    const button = host.querySelector('button')
    expect(button).toBeTruthy()
    expect(button!.getAttribute('aria-pressed')).toBe('false')
    expect(button!.getAttribute('aria-label')).toBe('stage.speech-output.meeting-mute')
    expect(host.querySelector('.i-solar\\:bell-outline')).toBeTruthy()

    button!.click()
    await nextTick()

    expect(store.meetingMuted).toBe(true)
    expect(store.effectiveSpeechMuted).toBe(true)
    expect(store.latestStopRequest?.reason).toBe('muted')
    expect(button!.getAttribute('aria-pressed')).toBe('true')
    expect(button!.getAttribute('aria-label')).toBe('stage.speech-output.meeting-unmute')
    expect(host.querySelector('.i-solar\\:bell-off-bold-duotone')).toBeTruthy()
    expect(command).toHaveBeenCalledWith({ kind: 'set-meeting-mute', enabled: true })

    button!.click()
    await nextTick()

    expect(store.meetingMuted).toBe(false)
    expect(command).toHaveBeenCalledWith({ kind: 'set-meeting-mute', enabled: false })
  })

  // ROOT CAUSE:
  //
  // With Zeno connected, the button showed no change on click.
  // `applyZenoMute` in `renderer/bridges/zeno.ts` overwrites `meetingMuted` with Zeno's value on each snapshot.
  // The button did not tell Zeno.
  //
  // We fixed this by sending the same `mute` command to Zeno.
  it('sends the toggled meeting mute to Zeno so Zeno snapshots keep the new state', async () => {
    const command = vi.fn(async (_cmd: ZenoCommand): Promise<ZenoSnapshot> => ({
      connected: true,
      endpoint: 'http://127.0.0.1:47841',
      paired: true,
      error: null,
      mute: null,
      notifications: [],
    }))
    cleanupZeno = installZenoConnection({
      command,
      tool: async () => undefined,
      authorize: async () => false,
      subscribe: () => () => undefined,
      registerSpeechHost: () => () => undefined,
    })

    const { host } = mountMeetingMute()
    await nextTick()

    const button = host.querySelector('button')
    expect(button).toBeTruthy()

    button!.click()
    await nextTick()

    expect(command).toHaveBeenLastCalledWith({ kind: 'mute', enabled: true, until: null })

    button!.click()
    await nextTick()

    expect(command).toHaveBeenLastCalledWith({ kind: 'mute', enabled: false, until: null })
  })

  it('keeps the local toggle when the Zeno command fails', async () => {
    cleanupZeno = installZenoConnection({
      command: async () => {
        throw new Error('zeno.connection_required')
      },
      tool: async () => undefined,
      authorize: async () => false,
      subscribe: () => () => undefined,
      registerSpeechHost: () => () => undefined,
    })

    const { host, store } = mountMeetingMute()
    await nextTick()

    host.querySelector('button')!.click()
    await nextTick()

    expect(store.meetingMuted).toBe(true)
  })

  it('works cleanly even when Muse bridge connection is absent', async () => {
    const { host, store } = mountMeetingMute()
    await nextTick()

    const button = host.querySelector('button')
    expect(button).toBeTruthy()

    button!.click()
    await nextTick()

    expect(store.meetingMuted).toBe(true)
    expect(store.effectiveSpeechMuted).toBe(true)
  })
})
