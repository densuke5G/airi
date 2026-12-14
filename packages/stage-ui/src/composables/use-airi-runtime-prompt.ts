import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { EMOTION_EmotionMotionName_value, EMOTION_VALUES } from '../constants/emotions'
import { useIrodoriSpeech } from './use-irodori-speech'

const RUNTIME_PROMPT_KEYS = [
  'base.prompt.emotion',
  'base.prompt.emoji',
  'base.prompt.suffix',
]

/**
 * Returns the localized emotion and emoji prompt for each model request.
 * When the speech provider is Irodori-TTS, it also teaches the model to write speech tags.
 */
export function useAiriRuntimePrompt() {
  const { locale, t, te } = useI18n()
  const usesIrodori = useIrodoriSpeech()

  return computed(() => {
    if (!RUNTIME_PROMPT_KEYS.every(key => te(key, locale.value)))
      return ''

    return [
      t('base.prompt.emotion'),
      EMOTION_VALUES
        .map(emotion => `- ${emotion} (Emotion for feeling ${EMOTION_EmotionMotionName_value[emotion]})`)
        .join('\n'),
      t('base.prompt.suffix'),
      t('base.prompt.emoji'),
      ...(usesIrodori.value ? [t('base.prompt.speech-tags')] : []),
    ].join('\n\n')
  })
}
