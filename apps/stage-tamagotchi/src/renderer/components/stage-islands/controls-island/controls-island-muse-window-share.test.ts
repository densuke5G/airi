// @vitest-environment jsdom
import type { MuseBridgeConnection } from '@proj-airi/stage-ui/services/muse/contracts'

import type { ControlsIslandPlacement } from './use-controls-island-placement'

import { installMuseBridgeConnection } from '@proj-airi/stage-ui/services/muse/connection'
import { emptyMuseBridgeSnapshot, emptyMuseWindowShareState } from '@proj-airi/stage-ui/services/muse/contracts'
import { createPinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'

import ControlsIslandMuseWindowShare from './controls-island-muse-window-share.vue'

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

function installConnection() {
  const listWindows = vi.fn<MuseBridgeConnection['listWindows']>(async () => [{ sourceId: 'window:11:0', name: 'Notepad' }])
  const setWindowShare = vi.fn<MuseBridgeConnection['setWindowShare']>(async () => ({
    enabled: true,
    sourceId: 'window:11:0',
    windowTitle: 'Notepad',
  }))
  cleanupBridge = installMuseBridgeConnection({
    command: async () => emptyMuseBridgeSnapshot(),
    subscribe: () => () => undefined,
    syncTurn: async () => undefined,
    registerSpeechHost: () => () => undefined,
    listWindows,
    getWindowShare: async () => emptyMuseWindowShareState(),
    setWindowShare,
    subscribeWindowShare: () => () => undefined,
  })
  return { listWindows, setWindowShare }
}

function mountButton() {
  const pinia = createPinia()
  const host = document.createElement('div')
  document.body.appendChild(host)
  const show = ref(false)

  const app = createApp({
    render: () => h(ControlsIslandMuseWindowShare, {
      'buttonStyle': 'base-btn',
      'iconClass': 'size-5',
      'show': show.value,
      'onUpdate:show': (value: boolean) => {
        show.value = value
      },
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

  return { host, show }
}

describe('controls-island-muse-window-share', () => {
  it('renders no button without a Muse bridge connection', async () => {
    const { host } = mountButton()
    await nextTick()

    expect(host.querySelector('button')).toBeNull()
  })

  it('opens the picker from the button, shares the picked window, and closes', async () => {
    const connection = installConnection()
    const { host, show } = mountButton()
    await nextTick()

    const button = host.querySelector('button')
    expect(button).toBeTruthy()
    expect(button!.getAttribute('aria-label')).toBe('stage.muse-window-share.button')
    expect(document.body.querySelector('[data-testid="muse-window-share-picker"]')).toBeNull()

    button!.click()
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="muse-window-share-picker"]')).toBeTruthy())
    expect(show.value).toBe(true)
    await vi.waitFor(() => expect(connection.listWindows).toHaveBeenCalledTimes(1))

    const picker = document.body.querySelector('[data-testid="muse-window-share-picker"]')!
    await vi.waitFor(() => expect(picker.querySelector('button[title="Notepad"]')).toBeTruthy())
    picker.querySelector<HTMLButtonElement>('button[title="Notepad"]')!.click()
    await nextTick()
    const start = Array.from(picker.querySelectorAll('button')).find(item => item.textContent?.includes('stage.muse-window-share.start'))
    expect(start).toBeTruthy()
    start!.click()

    await vi.waitFor(() => expect(connection.setWindowShare).toHaveBeenCalledExactlyOnceWith({ enabled: true, sourceId: 'window:11:0' }))
    await vi.waitFor(() => expect(show.value).toBe(false))
  })
})
