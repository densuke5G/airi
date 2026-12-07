import type { PushToTalkSource, PushToTalkState } from '../utils/push-to-talk'

import { electron } from '@proj-airi/electron-eventa'
import { getElectronEventaContext, useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { storeToRefs } from 'pinia'
import { onMounted, onScopeDispose, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'

import {
  electronPreparePushToTalk,
  electronPushToTalkShortcutTriggered,
  electronSetPushToTalkDucking,
  electronSetPushToTalkShortcut,
} from '../../shared/eventa'
import { useControlsIslandStore } from '../stores/controls-island'

/** The stage owns the hold state; Electron owns the shortcut and audio stream. */
export function usePushToTalkDesktop(options: {
  state: () => PushToTalkState
  start: () => void
  finish: () => void
  cancel: (source?: PushToTalkSource) => void
}) {
  const { t } = useI18n()
  const { pushToTalkShortcutEnabled } = storeToRefs(useControlsIslandStore())
  const getIsWindows = useElectronEventaInvoke(electron.app.isWindows)
  const prepare = useElectronEventaInvoke(electronPreparePushToTalk)
  const setDucking = useElectronEventaInvoke(electronSetPushToTalkDucking)
  const setShortcut = useElectronEventaInvoke(electronSetPushToTalkShortcut)
  const available = shallowRef(false)
  let disposed = false
  let stopListening: (() => void) | undefined

  function report(error: unknown) {
    console.warn('[PushToTalk] Desktop integration failed.', error)
  }

  onMounted(async () => {
    try {
      if (!await getIsWindows() || disposed)
        return
      stopListening = getElectronEventaContext().on(electronPushToTalkShortcutTriggered, (event) => {
        if (event?.body === 'cancel') {
          options.cancel()
          return
        }
        if (!pushToTalkShortcutEnabled.value)
          return
        if (event?.body === 'down')
          options.start()
        else if (event?.body === 'up')
          options.finish()
      })
      available.value = true
      await prepare()
    }
    catch (error) {
      report(error)
    }
  })

  watch(() => available.value && (options.state() === 'starting' || options.state() === 'recording'), (active) => {
    void setDucking({ active }).catch(report)
  }, { flush: 'sync' })

  watch(() => available.value && pushToTalkShortcutEnabled.value, async (enabled, _previous, onCleanup) => {
    let stale = false
    onCleanup(() => {
      stale = true
    })
    if (!enabled)
      options.cancel('shortcut')
    try {
      if (await setShortcut({ enabled }) || stale || !enabled)
        return
    }
    catch (error) {
      report(error)
      if (stale || !enabled)
        return
    }
    pushToTalkShortcutEnabled.value = false
    toast.error(t('tamagotchi.settings.pages.system.window-shortcuts.push-to-talk.failed'))
  })

  onScopeDispose(() => {
    disposed = true
    stopListening?.()
    if (available.value) {
      void setShortcut({ enabled: false }).catch(report)
      void setDucking({ active: false }).catch(report)
    }
  })
}
