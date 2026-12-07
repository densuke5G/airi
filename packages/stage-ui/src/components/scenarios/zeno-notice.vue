<script setup lang="ts">
import type { ZenoSnapshot } from '../../services/zeno/contracts'

import { Button, IconButton } from '@proj-airi/ui'
import { computed, onUnmounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { getZenoConnection, observeZenoConnection } from '../../services/zeno/connection'
import { setPresentedZenoNotice } from '../../services/zeno/presented-notice'

defineProps<{ avoidSide?: 'left' | 'right' }>()

const { t } = useI18n()
const snapshot = ref<ZenoSnapshot>()
const dismissed = reactive(new Set<string>())
const pendingId = ref<string>()
const failedId = ref<string>()
const notice = computed(() => {
  const latest = snapshot.value?.notifications.find(item => item.ack_status === 'unread'
    && item.status === 'pending' && item.presentation_policy === 'normal')
  return latest && !dismissed.has(latest.id) ? latest : undefined
})

async function acknowledge(id: string) {
  const connection = getZenoConnection()
  if (!connection || pendingId.value)
    return
  pendingId.value = id
  failedId.value = undefined
  try {
    const updated = await connection.command({ kind: 'ack', id })
    if (getZenoConnection() === connection)
      snapshot.value = updated
  }
  catch {
    failedId.value = id
  }
  finally {
    pendingId.value = undefined
  }
}

let unsubscribe: (() => void) | undefined
const stop = observeZenoConnection((connection) => {
  unsubscribe?.()
  snapshot.value = undefined
  if (!connection)
    return
  const update = (value: ZenoSnapshot) => {
    snapshot.value = value
  }
  unsubscribe = connection.subscribe(update)
  void connection.command({ kind: 'snapshot' }).then(update).catch(() => undefined)
})
watch(notice, value => setPresentedZenoNotice(value), { flush: 'post', immediate: true })
onUnmounted(() => {
  stop()
  unsubscribe?.()
  setPresentedZenoNotice(undefined)
})
</script>

<template>
  <aside
    v-if="notice"
    role="status"
    :aria-label="t('zeno.notifications')"
    :class="[
      'absolute bottom-4 z-20 mx-auto max-h-[min(13rem,calc(100%_-_2rem))] max-w-lg overflow-auto',
      avoidSide === 'left' ? 'left-16' : 'left-4',
      avoidSide === 'right' ? 'right-16' : 'right-4',
      'rounded-xl border p-4 shadow-lg',
      'border-neutral-200 bg-white text-neutral-800 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100',
    ]"
  >
    <div :class="['flex items-start justify-between gap-2']">
      <h3 class="font-semibold">
        Zeno · {{ notice.title }}
      </h3>
      <IconButton
        :class="['size-6']"
        icon="i-ph:x"
        :aria-label="t('zeno.dismiss-notice')"
        :title="t('zeno.dismiss-notice')"
        @click="dismissed.add(notice.id)"
      />
    </div>
    <p :class="['mt-2 whitespace-pre-wrap text-sm']">
      {{ notice.body }}
    </p>
    <p :class="['mt-2 text-xs']">
      {{ t('zeno.notice-dismiss-help') }}
    </p>
    <p v-if="failedId === notice.id" role="alert" :class="['mt-2 text-xs']">
      {{ t('zeno.operation-failed') }}
    </p>
    <div :class="['mt-2 flex flex-wrap gap-2']">
      <Button size="sm" :disabled="!snapshot?.connected || pendingId !== undefined" @click="acknowledge(notice.id)">
        {{ t('zeno.ack') }}
      </Button>
      <Button size="sm" @click="$router.push('/settings/zeno')">
        {{ t('zeno.open-notifications') }}
      </Button>
    </div>
  </aside>
</template>
