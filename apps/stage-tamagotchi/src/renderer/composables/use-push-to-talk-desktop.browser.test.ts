import en from '@proj-airi/i18n/locales/en'

import { createContext, defineInvokeHandler } from '@moeru/eventa'
import { electron } from '@proj-airi/electron-eventa'
import { createPinia } from 'pinia'
import { expect, it, vi } from 'vitest'
import { createApp } from 'vue'
import { createI18n } from 'vue-i18n'

import {
  electronPreparePushToTalk,
  electronPushToTalkShortcutTriggered,
  electronSetPushToTalkDucking,
  electronSetPushToTalkShortcut,
} from '../../shared/eventa'
import { useControlsIslandStore } from '../stores/controls-island'
import { PushToTalk } from '../utils/push-to-talk'
import { usePushToTalkDesktop } from './use-push-to-talk-desktop'

const context = createContext()

// NOTICE: The browser has no Electron bridge. Use real Eventa messages on an in-memory context.
// Remove the double when this test can run inside an Electron renderer.
vi.mock('@proj-airi/electron-vueuse', async () => {
  const { defineInvoke } = await import('@moeru/eventa')
  return {
    getElectronEventaContext: () => context,
    useElectronEventaInvoke: (event: Parameters<typeof defineInvoke>[1]) => defineInvoke(context, event),
  }
})

it('ducks on the shortcut press and releases audio while recognition is still pending', async () => {
  const pinia = createPinia()
  const settings = useControlsIslandStore(pinia)
  const original = settings.pushToTalkShortcutEnabled
  const setShortcut = vi.fn(() => true)
  const setDucking = vi.fn()
  const prepared = vi.fn()
  const recognized = Promise.withResolvers<void>()
  const pushToTalk = new PushToTalk({
    start: async () => true,
    finish: () => recognized.promise,
    cancel: async () => {},
    restore: async () => {},
  })
  const stopHandlers = [
    defineInvokeHandler(context, electron.app.isWindows, () => true),
    defineInvokeHandler(context, electronPreparePushToTalk, prepared),
    defineInvokeHandler(context, electronSetPushToTalkDucking, setDucking),
    defineInvokeHandler(context, electronSetPushToTalkShortcut, setShortcut),
  ]
  const app = createApp({
    setup() {
      usePushToTalkDesktop({
        state: () => pushToTalk.state.value,
        start: () => void pushToTalk.start('shortcut'),
        finish: () => void pushToTalk.finish('shortcut'),
        cancel: source => void pushToTalk.cancel(source),
      })
      return () => null
    },
  })
  settings.pushToTalkShortcutEnabled = false
  app.use(pinia).use(createI18n({ legacy: false, locale: 'en', messages: { en } })).mount(document.createElement('div'))
  try {
    await vi.waitFor(() => expect(prepared).toHaveBeenCalledOnce())
    expect(setShortcut).not.toHaveBeenCalled()
    settings.pushToTalkShortcutEnabled = true
    await vi.waitFor(() => expect(setShortcut).toHaveBeenCalledWith({ enabled: true }, expect.anything()))

    context.emit(electronPushToTalkShortcutTriggered, 'down')
    await vi.waitFor(() => expect(setDucking).toHaveBeenLastCalledWith({ active: true }, expect.anything()))
    context.emit(electronPushToTalkShortcutTriggered, 'up')
    await vi.waitFor(() => expect(setDucking).toHaveBeenLastCalledWith({ active: false }, expect.anything()))
    expect(pushToTalk.state.value).toBe('transcribing')

    recognized.resolve()
    await vi.waitFor(() => expect(pushToTalk.state.value).toBe('idle'))
    context.emit(electronPushToTalkShortcutTriggered, 'down')
    await vi.waitFor(() => expect(setDucking).toHaveBeenLastCalledWith({ active: true }, expect.anything()))
    context.emit(electronPushToTalkShortcutTriggered, 'cancel')
    await vi.waitFor(() => expect(setDucking).toHaveBeenLastCalledWith({ active: false }, expect.anything()))
    await vi.waitFor(() => expect(pushToTalk.state.value).toBe('idle'))
  }
  finally {
    recognized.resolve()
    app.unmount()
    settings.pushToTalkShortcutEnabled = original
    for (const stop of stopHandlers)
      stop()
  }
})
