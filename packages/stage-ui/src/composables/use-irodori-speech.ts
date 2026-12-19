import { getActivePinia, storeToRefs } from 'pinia'
import { computed, getCurrentInstance } from 'vue'

import { isIrodoriSpeech } from '../libs/speech/irodori'
import { useSpeechStore } from '../stores/modules/speech'
import { useProviderConfigStore } from '../stores/providers/config'

/**
 * Tells whether the active speech provider is an Irodori-TTS server.
 *
 * Use when:
 * - A prompt or a view must change only for Irodori-TTS v5, such as speech tags in the model instructions.
 *
 * Expects:
 * - The caller runs in a component setup or a store setup, with Pinia installed. The stores are created here,
 *   because the speech store needs the setup context for `useI18n()`. A read of the computed can come
 *   later from outside that context, such as a chat send, and then the stores already exist.
 *
 * Returns:
 * - A computed that follows the speech provider and its saved model.
 */
export function useIrodoriSpeech() {
  const { activeSpeechProvider } = storeToRefs(useSpeechStore())
  const providerConfigStore = useProviderConfigStore()

  return computed(() => isIrodoriSpeech(activeSpeechProvider.value, providerConfigStore.getProviderConfig(activeSpeechProvider.value)))
}

/**
 * Tells whether Pinia is available without making Vue warn about a missing injection.
 */
function hasPinia(): boolean {
  const instance = getCurrentInstance()
  if (instance)
    return Boolean(instance.appContext.config.globalProperties.$pinia)

  return Boolean(getActivePinia())
}

/**
 * Same as {@link useIrodoriSpeech}, for chat text components that also render without Pinia.
 *
 * Use when:
 * - A component only hides speech tags from the text that people read. Its tests, such as a plain text reply,
 *   mount it without Pinia, and it has no speech to follow there.
 *
 * Returns:
 * - A computed that is always false when no Pinia is installed.
 */
export function useIrodoriSpeechWhenAvailable() {
  return hasPinia() ? useIrodoriSpeech() : computed(() => false)
}
