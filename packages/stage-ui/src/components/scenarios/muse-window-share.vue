<script setup lang="ts">
import type { MuseBridgeConnection, MuseWindowShareState, MuseWindowSourceSummary } from '../../services/muse/contracts'

import { errorMessageFrom } from '@moeru/std'
import { Button, GhostButton, IconButton } from '@proj-airi/ui'
import { onUnmounted, ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'

import { observeMuseBridgeConnection } from '../../services/muse/connection'
import { emptyMuseWindowShareState } from '../../services/muse/contracts'

/**
 * Local controls for Muse window sharing. Renders nothing while no Muse bridge connection exists,
 * so shared stage code stays safe on targets without the bridge.
 *
 * - `picker` lists application windows and starts or stops the share.
 * - `badge` is the always visible indicator while a window is shared. Its stop button works in one click.
 */
const props = withDefaults(defineProps<{ mode?: 'picker' | 'badge' }>(), { mode: 'picker' })
const emit = defineEmits<{
  /** Runs after the local user started or stopped the share, with the state that the main process confirmed. */
  changed: [state: MuseWindowShareState]
}>()

const { t } = useI18n()
const connection = shallowRef<MuseBridgeConnection>()
const shareState = ref<MuseWindowShareState>(emptyMuseWindowShareState())
const windows = ref<MuseWindowSourceSummary[]>([])
const loadStatus = ref<'idle' | 'loading' | 'ready' | 'failed'>('idle')
const selectedSourceId = ref<string>()
const busy = ref(false)
const actionFailed = ref(false)

// A pushed state is newer than a pending read. The epochs drop the older answer.
let stateEpoch = 0
let loadEpoch = 0

async function refreshWindows() {
  const target = connection.value
  if (!target)
    return
  loadEpoch += 1
  const epoch = loadEpoch
  loadStatus.value = 'loading'
  try {
    const list = await target.listWindows()
    if (connection.value !== target || loadEpoch !== epoch)
      return
    windows.value = list
    if (!list.some(item => item.sourceId === selectedSourceId.value))
      selectedSourceId.value = list.find(item => item.sourceId === shareState.value.sourceId)?.sourceId
    loadStatus.value = 'ready'
  }
  catch (error) {
    if (connection.value !== target || loadEpoch !== epoch)
      return
    console.warn('[muse-window-share] failed to list windows', errorMessageFrom(error) ?? 'unknown')
    windows.value = []
    loadStatus.value = 'failed'
  }
}

async function applyShare(request: () => Promise<MuseWindowShareState>) {
  const target = connection.value
  if (!target || busy.value)
    return
  busy.value = true
  actionFailed.value = false
  try {
    const state = await request()
    if (connection.value === target) {
      stateEpoch += 1
      shareState.value = state
    }
    emit('changed', state)
  }
  catch (error) {
    console.warn('[muse-window-share] failed to change the shared window', errorMessageFrom(error) ?? 'unknown')
    actionFailed.value = true
  }
  finally {
    busy.value = false
  }
}

function startSharing() {
  const target = connection.value
  const sourceId = selectedSourceId.value
  if (!target || !sourceId)
    return
  void applyShare(() => target.setWindowShare({ enabled: true, sourceId }))
}

function stopSharing() {
  const target = connection.value
  if (!target)
    return
  void applyShare(() => target.setWindowShare({ enabled: false }))
}

let unsubscribeShare: (() => void) | undefined
const stopObserving = observeMuseBridgeConnection((next) => {
  unsubscribeShare?.()
  unsubscribeShare = undefined
  stateEpoch += 1
  loadEpoch += 1
  connection.value = next
  shareState.value = emptyMuseWindowShareState()
  windows.value = []
  selectedSourceId.value = undefined
  loadStatus.value = 'idle'
  actionFailed.value = false
  if (!next)
    return

  const epoch = stateEpoch
  unsubscribeShare = next.subscribeWindowShare((state) => {
    stateEpoch += 1
    shareState.value = state
  })
  next.getWindowShare().then((state) => {
    if (connection.value === next && stateEpoch === epoch)
      shareState.value = state
  }).catch((error) => {
    console.warn('[muse-window-share] failed to read the shared window', errorMessageFrom(error) ?? 'unknown')
  })
  if (props.mode === 'picker')
    void refreshWindows()
})

onUnmounted(() => {
  stopObserving()
  unsubscribeShare?.()
})
</script>

<template>
  <section
    v-if="connection && mode === 'picker'"
    data-testid="muse-window-share-picker"
    :class="['flex w-72 max-w-full flex-col gap-3']"
  >
    <header :class="['flex items-start justify-between gap-2']">
      <div :class="['min-w-0']">
        <h3 :class="['text-sm font-semibold']">
          {{ t('stage.muse-window-share.title') }}
        </h3>
        <p :class="['mt-1 text-xs text-neutral-500 dark:text-neutral-400']">
          {{ t('stage.muse-window-share.description') }}
        </p>
      </div>
      <IconButton
        :class="['size-6']"
        icon="i-solar:refresh-linear"
        :disabled="loadStatus === 'loading'"
        :aria-label="t('stage.muse-window-share.refresh')"
        :title="t('stage.muse-window-share.refresh')"
        @click="refreshWindows"
      />
    </header>

    <p v-if="loadStatus === 'loading'" role="status" :class="['text-xs text-neutral-500 dark:text-neutral-400']">
      {{ t('stage.muse-window-share.loading') }}
    </p>
    <div v-else-if="loadStatus === 'failed'" role="alert" :class="['flex flex-col items-start gap-2 text-xs']">
      <p>{{ t('stage.muse-window-share.load-failed') }}</p>
      <Button size="sm" @click="refreshWindows">
        {{ t('stage.muse-window-share.retry') }}
      </Button>
    </div>
    <p v-else-if="windows.length === 0" role="status" :class="['text-xs text-neutral-500 dark:text-neutral-400']">
      {{ t('stage.muse-window-share.empty') }}
    </p>
    <ul v-else :class="['max-h-60 flex flex-col gap-1 overflow-y-auto']">
      <li v-for="item in windows" :key="item.sourceId">
        <GhostButton
          block
          size="sm"
          :class="['justify-start!']"
          :active="item.sourceId === selectedSourceId"
          :aria-pressed="item.sourceId === selectedSourceId"
          :title="item.name"
          @click="selectedSourceId = item.sourceId"
        >
          <span :class="['block max-w-60 truncate']">{{ item.name }}</span>
        </GhostButton>
      </li>
    </ul>

    <div :class="['flex flex-wrap gap-2']">
      <Button
        size="sm"
        color="primary"
        variant="primary"
        :disabled="!selectedSourceId"
        :loading="busy"
        @click="startSharing"
      >
        {{ t('stage.muse-window-share.start') }}
      </Button>
      <Button v-if="shareState.enabled" size="sm" :disabled="busy" @click="stopSharing">
        {{ t('stage.muse-window-share.stop') }}
      </Button>
    </div>
    <p v-if="actionFailed" role="alert" :class="['text-xs']">
      {{ t('stage.muse-window-share.share-failed') }}
    </p>
  </section>

  <aside
    v-else-if="connection && mode === 'badge' && shareState.enabled"
    role="status"
    data-testid="muse-window-share-badge"
    :class="[
      'absolute inset-x-0 top-3 z-20 mx-auto w-fit max-w-[calc(100%_-_10rem)]',
      'flex items-center gap-2 px-3 py-1.5',
      'rounded-xl border shadow-lg backdrop-blur-xl',
      'border-neutral-200 bg-neutral-100/80 text-neutral-800',
      'dark:border-neutral-800 dark:bg-neutral-900/80 dark:text-neutral-100',
    ]"
  >
    <div :class="['i-solar:monitor-bold-duotone size-4 shrink-0']" />
    <span :class="['min-w-0 truncate text-sm font-medium']">
      {{ t('stage.muse-window-share.badge', { name: shareState.windowTitle ?? '' }) }}
    </span>
    <Button size="sm" :disabled="busy" @click="stopSharing">
      {{ t('stage.muse-window-share.stop') }}
    </Button>
  </aside>
</template>
