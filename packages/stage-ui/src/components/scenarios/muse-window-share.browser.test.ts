import type { MuseBridgeConnection, MuseWindowShareState, MuseWindowSourceSummary } from '../../services/muse/contracts'

import locales from '@proj-airi/i18n/locales'

import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render } from 'vitest-browser-vue'
import { createI18n } from 'vue-i18n'

import MuseWindowShare from './muse-window-share.vue'

import { installMuseBridgeConnection } from '../../services/muse/connection'
import { emptyMuseBridgeSnapshot, emptyMuseWindowShareState } from '../../services/muse/contracts'

import 'virtual:uno.css'

const notepad: MuseWindowSourceSummary = { sourceId: 'window:11:0', name: 'Notepad' }
const calculator: MuseWindowSourceSummary = { sourceId: 'window:13:0', name: 'Calculator' }

let uninstall: (() => void) | undefined
afterEach(() => {
  cleanup()
  uninstall?.()
  uninstall = undefined
})

function sharingState(source: MuseWindowSourceSummary): MuseWindowShareState {
  return { enabled: true, sourceId: source.sourceId, windowTitle: source.name }
}

function installConnection(options: { windows?: MuseWindowSourceSummary[], initial?: MuseWindowShareState } = {}) {
  let push: (state: MuseWindowShareState) => void = () => undefined
  const listWindows = vi.fn<MuseBridgeConnection['listWindows']>(async () => options.windows ?? [notepad, calculator])
  const getWindowShare = vi.fn<MuseBridgeConnection['getWindowShare']>(async () => options.initial ?? emptyMuseWindowShareState())
  const setWindowShare = vi.fn<MuseBridgeConnection['setWindowShare']>(async (input) => {
    const state = input.enabled
      ? sharingState([notepad, calculator].find(item => item.sourceId === input.sourceId) ?? notepad)
      : emptyMuseWindowShareState()
    push(state)
    return state
  })
  uninstall = installMuseBridgeConnection({
    command: async () => emptyMuseBridgeSnapshot(),
    subscribe: () => () => undefined,
    syncTurn: async () => undefined,
    registerSpeechHost: () => () => undefined,
    listWindows,
    getWindowShare,
    setWindowShare,
    subscribeWindowShare: (listener) => {
      push = listener
      return () => {
        push = () => undefined
      }
    },
  })
  return { listWindows, getWindowShare, setWindowShare, push: (state: MuseWindowShareState) => push(state) }
}

function mountShare(mode: 'picker' | 'badge') {
  return render(MuseWindowShare, {
    props: { mode },
    global: { plugins: [createI18n({ legacy: false, locale: 'en', messages: locales })] },
  })
}

it.each(['picker', 'badge'] as const)('renders nothing in %s mode without a Muse bridge connection', async (mode) => {
  const screen = mountShare(mode)

  await Promise.resolve()
  expect(screen.container.querySelector('[data-testid^="muse-window-share"]')).toBeNull()
  expect(screen.container.querySelector('button')).toBeNull()
})

it('lists windows, needs a selection, and starts sharing only the picked window', async () => {
  const connection = installConnection()
  const screen = mountShare('picker')

  await expect.element(screen.getByRole('button', { name: 'Calculator' })).toBeVisible()
  const start = screen.getByRole('button', { name: 'Share this window' })
  await expect.element(start).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Stop sharing' }).elements()).toHaveLength(0)

  await screen.getByRole('button', { name: 'Calculator' }).click()
  await expect.element(screen.getByRole('button', { name: 'Calculator' })).toHaveAttribute('aria-pressed', 'true')
  await start.click()

  await vi.waitFor(() => expect(connection.setWindowShare).toHaveBeenCalledExactlyOnceWith({ enabled: true, sourceId: calculator.sourceId }))
  await expect.element(screen.getByRole('button', { name: 'Stop sharing' })).toBeVisible()
  expect(connection.listWindows).toHaveBeenCalledTimes(1)
})

it('stops sharing from the picker and preselects the window that is already shared', async () => {
  const connection = installConnection({ initial: sharingState(calculator) })
  const screen = mountShare('picker')

  await expect.element(screen.getByRole('button', { name: 'Calculator' })).toHaveAttribute('aria-pressed', 'true')
  await screen.getByRole('button', { name: 'Stop sharing' }).click()

  await vi.waitFor(() => expect(connection.setWindowShare).toHaveBeenCalledExactlyOnceWith({ enabled: false }))
  await expect.element(screen.getByRole('button', { name: 'Stop sharing' })).not.toBeInTheDocument()
})

it('shows the empty state and reloads the list on demand', async () => {
  const connection = installConnection({ windows: [] })
  const screen = mountShare('picker')

  await expect.element(screen.getByText('No windows found.')).toBeVisible()
  connection.listWindows.mockResolvedValueOnce([notepad])
  await screen.getByRole('button', { name: 'Reload windows' }).click()

  await expect.element(screen.getByRole('button', { name: 'Notepad' })).toBeVisible()
  expect(connection.listWindows).toHaveBeenCalledTimes(2)
})

it('shows a load failure with a retry, and a share failure alert that keeps sharing off', async () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const connection = installConnection()
  connection.listWindows.mockRejectedValueOnce(new Error('capture unavailable'))
  const screen = mountShare('picker')

  await expect.element(screen.getByRole('alert')).toHaveTextContent('Cannot load the windows.')
  await screen.getByRole('button', { name: 'Try again' }).click()
  await screen.getByRole('button', { name: 'Notepad' }).click()

  connection.setWindowShare.mockRejectedValueOnce(new Error('muse_bridge.window_not_found'))
  await screen.getByRole('button', { name: 'Share this window' }).click()
  await expect.element(screen.getByRole('alert')).toHaveTextContent('Cannot share this window.')
  expect(warnSpy).toHaveBeenCalledWith('[muse-window-share] failed to list windows', 'capture unavailable')
  expect(screen.getByRole('button', { name: 'Stop sharing' }).elements()).toHaveLength(0)
})

it('shows the badge only while a window is shared and stops with one click', async () => {
  const connection = installConnection()
  const screen = mountShare('badge')

  await vi.waitFor(() => expect(connection.getWindowShare).toHaveBeenCalledTimes(1))
  expect(screen.container.querySelector('[data-testid="muse-window-share-badge"]')).toBeNull()
  expect(connection.listWindows).not.toHaveBeenCalled()

  connection.push(sharingState(notepad))
  await expect.element(screen.getByRole('status')).toHaveTextContent('Sharing with Muse: Notepad')

  await screen.getByRole('button', { name: 'Stop sharing' }).click()
  await vi.waitFor(() => expect(connection.setWindowShare).toHaveBeenCalledExactlyOnceWith({ enabled: false }))
  await expect.element(screen.getByRole('status')).not.toBeInTheDocument()
})

it('shows the badge for a share that exists at mount and removes it when the main process resets the share', async () => {
  const connection = installConnection({ initial: sharingState(notepad) })
  const screen = mountShare('badge')

  await expect.element(screen.getByRole('status')).toHaveTextContent('Sharing with Muse: Notepad')

  connection.push(emptyMuseWindowShareState())
  await expect.element(screen.getByRole('status')).not.toBeInTheDocument()
})
