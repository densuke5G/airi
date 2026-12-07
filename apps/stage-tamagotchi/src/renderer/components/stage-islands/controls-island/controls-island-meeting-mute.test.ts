// @vitest-environment jsdom
import type { ControlsIslandPlacement } from './use-controls-island-placement'

import { installMuseBridgeConnection } from '@proj-airi/stage-ui/services/muse/connection'
import { emptyMuseBridgeSnapshot, emptyMuseWindowShareState } from '@proj-airi/stage-ui/services/muse/contracts'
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

afterEach(() => {
  cleanupApp?.()
  cleanupApp = undefined
  cleanupBridge?.()
  cleanupBridge = undefined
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
