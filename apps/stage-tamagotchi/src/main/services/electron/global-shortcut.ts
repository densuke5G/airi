import type { createContext } from '@moeru/eventa/adapters/electron/main'
import type { ShortcutBinding, ShortcutRegistrationResult } from '@proj-airi/stage-shared/global-shortcut'
import type { BrowserWindow } from 'electron'

import type { ElectronShortcutTriggerPhase } from '../../../shared/eventa'
import type { UiohookDriver } from './global-shortcut-uiohook'

import { useLogg } from '@guiiai/logg'
import { defineInvokeHandler } from '@moeru/eventa'
import { formatElectronAccelerator, ShortcutFailureReasons } from '@proj-airi/stage-shared/global-shortcut'
import { globalShortcut } from 'electron'

import {
  electronShortcutList,
  electronShortcutRegister,
  electronShortcutTriggered,
  electronShortcutUnregister,
  electronShortcutUnregisterAll,
} from '../../../shared/eventa'
import { onAppBeforeQuit } from '../../libs/bootkit/lifecycle'

export type EventaContext = ReturnType<typeof createContext>['context']

export interface RegisterWindowParams {
  context: EventaContext
  window: BrowserWindow
}

export interface RegisterMainShortcutParams {
  binding: ShortcutBinding
  onTriggered: () => void
}

export interface GlobalShortcutService {
  registerWindow: (params: RegisterWindowParams) => void
  registerMainShortcut: (params: RegisterMainShortcutParams) => ShortcutRegistrationResult
  registerHeldShortcut: (binding: ShortcutBinding, onTriggered: (phase: ElectronShortcutTriggerPhase) => void) => Promise<ShortcutRegistrationResult & { release?: () => void }>
  dispose: () => void
}

type ActiveBinding
  = | { binding: ShortcutBinding, owner: 'renderer', driver: 'electron', electronAccelerator: string }
    | { binding: ShortcutBinding, owner: 'main', driver: 'electron', electronAccelerator: string, onTriggered: () => void }
    | { binding: ShortcutBinding, owner: 'renderer', driver: 'uiohook' }
    | { binding: ShortcutBinding, owner: 'main', driver: 'uiohook', onTriggered: (phase: ElectronShortcutTriggerPhase) => void }

export function setupGlobalShortcutService(): GlobalShortcutService {
  const log = useLogg('global-shortcut').useGlobalConfig()

  const contexts = new Set<EventaContext>()
  const active = new Map<string, ActiveBinding>()

  function broadcastTriggered(id: string, phase: ElectronShortcutTriggerPhase) {
    const entry = active.get(id)
    if (entry?.owner === 'main' && entry.driver === 'uiohook') {
      entry.onTriggered(phase)
      return
    }
    for (const context of contexts) {
      try {
        context.emit(electronShortcutTriggered, { id, phase })
      }
      catch (error) {
        log.withError(error).warn(`Failed to emit shortcut trigger for "${id}"`)
      }
    }
  }

  let uiohookDriver: UiohookDriver | undefined

  function tryRegisterElectron(binding: ShortcutBinding): ShortcutRegistrationResult {
    const electronAccelerator = formatElectronAccelerator(binding.accelerator)
    const ok = globalShortcut.register(electronAccelerator, () => broadcastTriggered(binding.id, 'down'))

    if (!ok) {
      // `globalShortcut.register` returns false for several distinct
      // causes (held by another app, or denied by the OS for media
      // keys / Accessibility-gated combos on macOS). Electron does not
      // expose which case applied, so this driver reports `Conflict`
      // for both. The uiohook driver path can emit `Denied` directly.
      return { id: binding.id, ok: false, reason: ShortcutFailureReasons.Conflict }
    }

    active.set(binding.id, { binding, owner: 'renderer', driver: 'electron', electronAccelerator })
    return { id: binding.id, ok: true }
  }

  async function tryRegisterUiohook(binding: ShortcutBinding, onTriggered?: (phase: ElectronShortcutTriggerPhase) => void): Promise<ShortcutRegistrationResult> {
    if (!uiohookDriver) {
      // NOTICE:
      // uiohook-napi@1.5.5 ships an x86-64 binary in its Linux ARM64 prebuild.
      // Loading the existing driver only when needed keeps AIRI startup working.
      // Source: https://app.unpkg.com/uiohook-napi@1.5.5/files/prebuilds/linux-arm64
      // Remove this workaround when that prebuild contains an ARM64 binary.
      try {
        const { createUiohookDriver } = await import('./global-shortcut-uiohook')
        uiohookDriver ??= createUiohookDriver({ broadcastTriggered, logger: log })
      }
      catch (error) {
        log.withError(error).warn('uiohook driver is unavailable on this system')
        return { id: binding.id, ok: false, reason: ShortcutFailureReasons.Unsupported }
      }
    }

    const conflict = registrationConflict(binding)
    if (conflict)
      return { id: binding.id, ok: false, reason: conflict }

    const result = uiohookDriver.tryRegister(binding)
    if (result.ok) {
      active.set(binding.id, onTriggered
        ? { binding, owner: 'main', driver: 'uiohook', onTriggered }
        : { binding, owner: 'renderer', driver: 'uiohook' })
    }
    return result
  }

  function registrationConflict(binding: ShortcutBinding, allowRebind = false) {
    const accelerator = formatElectronAccelerator(binding.accelerator)
    for (const entry of active.values()) {
      if (entry.binding.id === binding.id) {
        if (!allowRebind)
          return ShortcutFailureReasons.DuplicateId
      }
      else if (formatElectronAccelerator(entry.binding.accelerator) === accelerator) {
        return ShortcutFailureReasons.Conflict
      }
    }
  }

  async function registerHeldShortcut(binding: ShortcutBinding, onTriggered: (phase: ElectronShortcutTriggerPhase) => void) {
    const result = await tryRegisterUiohook({ ...binding, receiveKeyUps: true }, onTriggered)
    if (!result.ok)
      return result
    const entry = active.get(binding.id)
    return {
      ...result,
      release() {
        if (entry && active.get(binding.id) === entry)
          releaseEntry(binding.id, entry)
      },
    }
  }

  // Main-owned shortcuts stay live without a renderer context.
  function registerMainShortcut({ binding, onTriggered }: RegisterMainShortcutParams): ShortcutRegistrationResult {
    const existing = active.get(binding.id)
    if (existing && (existing.owner !== 'main' || existing.driver !== 'electron'))
      return { id: binding.id, ok: false, reason: ShortcutFailureReasons.DuplicateId }
    const conflict = registrationConflict(binding, true)
    if (conflict)
      return { id: binding.id, ok: false, reason: conflict }

    const electronAccelerator = formatElectronAccelerator(binding.accelerator)
    const nextEntry: ActiveBinding = { binding, owner: 'main', driver: 'electron', electronAccelerator, onTriggered }
    if (existing?.electronAccelerator === electronAccelerator) {
      releaseEntry(binding.id, existing)
      if (globalShortcut.register(electronAccelerator, onTriggered)) {
        active.set(binding.id, nextEntry)
        return { id: binding.id, ok: true }
      }

      if (globalShortcut.register(existing.electronAccelerator, existing.onTriggered))
        active.set(binding.id, existing)
      else
        log.warn(`Failed to restore main-owned shortcut "${binding.id}" after rebinding failure`)
      return { id: binding.id, ok: false, reason: ShortcutFailureReasons.Conflict }
    }

    if (!globalShortcut.register(electronAccelerator, onTriggered))
      return { id: binding.id, ok: false, reason: ShortcutFailureReasons.Conflict }

    if (existing)
      releaseEntry(binding.id, existing)
    active.set(binding.id, nextEntry)
    return { id: binding.id, ok: true }
  }

  function releaseEntry(id: string, entry: ActiveBinding): void {
    if (entry.driver === 'electron') {
      try {
        globalShortcut.unregister(entry.electronAccelerator)
      }
      catch (error) {
        log.withError(error).warn(`Failed to unregister accelerator for "${id}"`)
      }
    }
    else {
      uiohookDriver?.unregisterById(id)
    }
    active.delete(id)
  }

  function tryRegister(binding: ShortcutBinding): ShortcutRegistrationResult | Promise<ShortcutRegistrationResult> {
    const conflict = registrationConflict(binding)
    if (conflict)
      return { id: binding.id, ok: false, reason: conflict }

    return binding.receiveKeyUps
      ? tryRegisterUiohook(binding)
      : tryRegisterElectron(binding)
  }

  function unregisterById(id: string): void {
    const entry = active.get(id)
    if (!entry || entry.owner === 'main')
      return

    releaseEntry(id, entry)
  }

  // Renderer resets must not drop main-owned shortcuts such as Spotlight.
  function unregisterAll(includeMainOwned = false): void {
    for (const [id, entry] of active) {
      if (!includeMainOwned && entry.owner === 'main')
        continue
      releaseEntry(id, entry)
    }
  }

  const registerWindow: GlobalShortcutService['registerWindow'] = ({ context, window }) => {
    contexts.add(context)
    window.on('closed', () => {
      contexts.delete(context)
    })

    defineInvokeHandler(context, electronShortcutRegister, (binding) => {
      if (!binding.id) {
        throw new TypeError('electronShortcutRegister called with invalid binding payload')
      }
      return tryRegister(binding)
    })

    defineInvokeHandler(context, electronShortcutUnregister, (payload) => {
      if (!payload.id)
        return
      unregisterById(payload.id)
    })

    defineInvokeHandler(context, electronShortcutUnregisterAll, () => {
      unregisterAll()
    })

    defineInvokeHandler(context, electronShortcutList, () => {
      return Array.from(active.values(), entry => entry.binding)
    })
  }

  const dispose: GlobalShortcutService['dispose'] = () => {
    unregisterAll(true)
    uiohookDriver?.dispose()
    contexts.clear()
  }

  onAppBeforeQuit(() => dispose())

  return { registerWindow, registerMainShortcut, registerHeldShortcut, dispose }
}
