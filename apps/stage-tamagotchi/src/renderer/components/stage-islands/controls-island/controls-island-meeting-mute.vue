<script setup lang="ts">
import { getOptionalMuseBridgeConnection } from '@proj-airi/stage-ui/services/muse/connection'
import { getZenoConnection } from '@proj-airi/stage-ui/services/zeno/connection'
import { useSpeechOutputControlStore } from '@proj-airi/stage-ui/stores/speech-output-control'
import { storeToRefs } from 'pinia'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import ControlButtonTooltip from './control-button-tooltip.vue'
import ControlButton from './control-button.vue'

defineProps<{
  buttonStyle: string
  iconClass: string
}>()

const { t } = useI18n()
const speechOutputControlStore = useSpeechOutputControlStore()
const { meetingMuted } = storeToRefs(speechOutputControlStore)

const label = computed(() => meetingMuted.value
  ? t('stage.speech-output.meeting-unmute')
  : t('stage.speech-output.meeting-mute'))

function toggleMeetingMute() {
  const next = !meetingMuted.value
  speechOutputControlStore.setMeetingMuted(next)
  void getOptionalMuseBridgeConnection()?.command({ kind: 'set-meeting-mute', enabled: next }).catch(() => undefined)
  // While Zeno is connected, each Zeno snapshot overwrites `meetingMuted` with Zeno's meeting mute.
  // Zeno must receive the same value, or the next snapshot reverts the toggle.
  // When Zeno is not connected, main rejects the command and the local toggle stays.
  void getZenoConnection()?.command({ kind: 'mute', enabled: next, until: null }).catch(() => undefined)
}
</script>

<template>
  <ControlButtonTooltip side="inward" as-child>
    <ControlButton
      :button-style="[buttonStyle, meetingMuted ? 'bg-amber-500/20! dark:bg-amber-400/20! ring-1 ring-amber-500/40' : ''].join(' ')"
      :aria-label="label"
      :aria-pressed="meetingMuted"
      @click="toggleMeetingMute"
    >
      <div
        v-if="meetingMuted"
        :class="[
          iconClass,
          'i-solar:bell-off-bold-duotone',
          'text-amber-600 dark:text-amber-400',
        ]"
      />
      <div
        v-else
        :class="[
          iconClass,
          'i-solar:bell-outline',
          'text-neutral-800 dark:text-neutral-300',
        ]"
      />
    </ControlButton>

    <template #tooltip>
      {{ label }}
    </template>
  </ControlButtonTooltip>
</template>
