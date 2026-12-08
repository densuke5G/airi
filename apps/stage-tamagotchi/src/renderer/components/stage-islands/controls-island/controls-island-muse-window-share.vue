<script setup lang="ts">
import type { MuseBridgeConnection } from '@proj-airi/stage-ui/services/muse/contracts'

import { MuseWindowShare } from '@proj-airi/stage-ui/components'
import { observeMuseBridgeConnection } from '@proj-airi/stage-ui/services/muse/connection'
import { DialogContent, DialogOverlay, DialogPortal, DialogRoot, DialogTitle, VisuallyHidden } from 'reka-ui'
import { onUnmounted, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'

import ControlButtonTooltip from './control-button-tooltip.vue'
import ControlButton from './control-button.vue'

defineProps<{
  buttonStyle: string
  iconClass: string
}>()

/** The island treats the open picker as an active overlay, so it stays expanded and clickable. */
const show = defineModel('show', { type: Boolean, default: false })

const { t } = useI18n()
const connection = shallowRef<MuseBridgeConnection>()
const stopObserving = observeMuseBridgeConnection((next) => {
  connection.value = next
  if (!next)
    show.value = false
})
onUnmounted(stopObserving)
</script>

<template>
  <template v-if="connection">
    <ControlButtonTooltip side="inward" as-child>
      <ControlButton
        :button-style="buttonStyle"
        :aria-label="t('stage.muse-window-share.button')"
        aria-haspopup="dialog"
        :aria-expanded="show"
        @click="show = true"
      >
        <div :class="[iconClass, 'i-solar:monitor-outline', 'text-neutral-800 dark:text-neutral-300']" />
      </ControlButton>

      <template #tooltip>
        {{ t('stage.muse-window-share.button') }}
      </template>
    </ControlButtonTooltip>

    <DialogRoot :open="show" @update:open="value => show = value">
      <DialogPortal>
        <DialogOverlay
          :class="[
            'fixed inset-0 z-[9999] bg-black/30',
            'data-[state=open]:animate-fadeIn data-[state=closed]:animate-fadeOut',
          ]"
        />
        <DialogContent
          :aria-describedby="undefined"
          :class="[
            'fixed left-1/2 top-1/2 z-[9999] max-h-[calc(100dvh-1rem)] max-w-[calc(100dvw-1rem)]',
            'overflow-y-auto rounded-2xl p-5 shadow-xl outline-none',
            'bg-white text-neutral-800 dark:bg-neutral-900 dark:text-neutral-100',
            '-translate-x-1/2 -translate-y-1/2',
            'data-[state=open]:animate-contentShow data-[state=closed]:animate-contentHide',
          ]"
        >
          <VisuallyHidden>
            <DialogTitle>{{ t('stage.muse-window-share.button') }}</DialogTitle>
          </VisuallyHidden>
          <MuseWindowShare mode="picker" @changed="show = false" />
        </DialogContent>
      </DialogPortal>
    </DialogRoot>
  </template>
</template>
