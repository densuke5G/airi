import type { BrowserWindow } from 'electron'

import type { EventaContext, GlobalShortcutService } from './global-shortcut'

import { platform } from 'node:process'

import { defineInvokeHandler } from '@moeru/eventa'
import { powerMonitor } from 'electron'

import {
  electronPreparePushToTalk,
  electronPushToTalkShortcutTriggered,
  electronSetPushToTalkDucking,
  electronSetPushToTalkShortcut,
} from '../../../shared/eventa'
import { pushToTalkShortcut } from '../../../shared/push-to-talk-shortcut'
import { createCommunicationsAudio } from './communications-audio'

/** Ties Windows audio ducking and the optional hold shortcut to the stage window. */
export function registerPushToTalk(window: BrowserWindow, context: EventaContext, globalShortcut: GlobalShortcutService) {
  if (platform !== 'win32')
    return

  const audio = createCommunicationsAudio()
  let releaseShortcut: (() => void) | undefined
  let shortcutUpdate = Promise.resolve(true)
  let rendererGeneration = 0

  const stopPrepare = defineInvokeHandler(context, electronPreparePushToTalk, (_, options) => {
    if (options?.raw.ipcMainEvent.sender === window.webContents)
      audio.prepare()
  })
  const stopDucking = defineInvokeHandler(context, electronSetPushToTalkDucking, ({ active }, options) => {
    if (options?.raw.ipcMainEvent.sender !== window.webContents)
      return
    audio.setActive(active === true && window.isVisible() && !window.isMinimized())
  })
  const stopShortcut = defineInvokeHandler(context, electronSetPushToTalkShortcut, ({ enabled }, options) => {
    if (options?.raw.ipcMainEvent.sender !== window.webContents)
      return false
    const generation = rendererGeneration
    async function update() {
      if (generation !== rendererGeneration)
        return false
      if (!enabled) {
        releaseShortcut?.()
        releaseShortcut = undefined
        return true
      }
      if (releaseShortcut)
        return true

      const result = await globalShortcut.registerHeldShortcut(pushToTalkShortcut, (phase) => {
        if (generation === rendererGeneration && window.isVisible() && !window.isMinimized())
          context.emit(electronPushToTalkShortcutTriggered, phase)
      })
      if (generation !== rendererGeneration) {
        result.release?.()
        return false
      }
      releaseShortcut = result.release
      return result.ok
    }

    shortcutUpdate = shortcutUpdate.then(update, update)
    return shortcutUpdate
  })

  function resetRenderer() {
    rendererGeneration++
    releaseShortcut?.()
    releaseShortcut = undefined
    audio.dispose()
  }

  function cancelForPowerChange() {
    audio.setActive(false)
    if (!window.webContents.isDestroyed())
      context.emit(electronPushToTalkShortcutTriggered, 'cancel')
  }

  powerMonitor.on('lock-screen', cancelForPowerChange)
  powerMonitor.on('suspend', cancelForPowerChange)
  window.on('hide', () => audio.setActive(false))
  window.on('minimize', () => audio.setActive(false))
  window.webContents.on('did-frame-navigate', (_event, _url, _httpResponseCode, _httpStatusText, isMainFrame) => {
    if (isMainFrame)
      resetRenderer()
  })
  window.webContents.on('render-process-gone', resetRenderer)
  window.once('closed', () => {
    resetRenderer()
    powerMonitor.off('lock-screen', cancelForPowerChange)
    powerMonitor.off('suspend', cancelForPowerChange)
    stopPrepare()
    stopDucking()
    stopShortcut()
  })
}
