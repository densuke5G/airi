import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useSpeechStore } from '../stores/modules/speech'
import { useProviderConfigStore } from '../stores/providers/config'
import { useAiriRuntimePrompt } from './use-airi-runtime-prompt'

const i18nMock = vi.hoisted(() => ({
  hasTranslation: vi.fn<(key: string, locale: string) => boolean>(),
  locale: { value: 'en' },
  insideSetup: true,
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => {
    // The real `useI18n()` throws outside a setup function, so the mock does the same.
    if (!i18nMock.insideSetup)
      throw new Error('Must be called at the top of a `setup` function')

    return {
      locale: i18nMock.locale,
      t: (key: string) => key,
      te: (key: string, currentLocale: string) => i18nMock.hasTranslation(key, currentLocale),
    }
  },
}))

beforeEach(() => {
  i18nMock.insideSetup = true
  setActivePinia(createPinia())
})

describe('useAiriRuntimePrompt', () => {
  it('returns no prompt for a locale that still uses the combined prompt', () => {
    i18nMock.hasTranslation.mockReturnValue(false)

    expect(useAiriRuntimePrompt().value).toBe('')
  })

  it('assembles the emotion and emoji prompt for a split locale', () => {
    i18nMock.hasTranslation.mockReturnValue(true)

    const prompt = useAiriRuntimePrompt().value

    expect(prompt).toContain('base.prompt.emotion')
    expect(prompt).toContain('base.prompt.suffix')
    expect(prompt).toContain('base.prompt.emoji')
  })

  it('does not teach speech tags while the speech provider is the default no-op provider', () => {
    i18nMock.hasTranslation.mockReturnValue(true)

    expect(useSpeechStore().activeSpeechProvider).toBe('speech-noop')
    expect(useAiriRuntimePrompt().value).not.toContain('base.prompt.speech-tags')
  })

  it('creates the speech store in setup, so a later read outside setup works', () => {
    i18nMock.hasTranslation.mockReturnValue(true)
    const prompt = useAiriRuntimePrompt()

    // A chat send reads the prompt long after setup ended. The speech store needs `useI18n()` to create itself.
    i18nMock.insideSetup = false

    expect(prompt.value).not.toContain('base.prompt.speech-tags')
  })

  it('does not teach speech tags when the speech provider has no saved config', () => {
    i18nMock.hasTranslation.mockReturnValue(true)
    useSpeechStore().activeSpeechProvider = 'openai-compatible-audio-speech'

    expect(useAiriRuntimePrompt().value).not.toContain('base.prompt.speech-tags')
  })
})

describe('useAiriRuntimePrompt with a speech provider', () => {
  beforeEach(() => {
    i18nMock.hasTranslation.mockReturnValue(true)
  })

  /** Selects a speech provider the way the speech settings do, with the model saved in the provider config. */
  function selectSpeechProvider(providerId: string, config: Record<string, unknown>) {
    useProviderConfigStore().ensureProvider(providerId, providerId, config)
    useSpeechStore().activeSpeechProvider = providerId
  }

  it('adds the speech tag section when the provider is Irodori-TTS', () => {
    selectSpeechProvider('openai-compatible-audio-speech', { model: 'irodori-tts' })

    const prompt = useAiriRuntimePrompt().value

    expect(prompt).toContain('base.prompt.emotion')
    expect(prompt.endsWith('base.prompt.speech-tags')).toBe(true)
  })

  it('does not add the speech tag section for another model on the same provider', () => {
    selectSpeechProvider('openai-compatible-audio-speech', { model: 'tts-1' })

    expect(useAiriRuntimePrompt().value).not.toContain('base.prompt.speech-tags')
  })

  it('does not add the speech tag section for another speech provider', () => {
    selectSpeechProvider('openai-audio-speech', { model: 'irodori-tts' })

    expect(useAiriRuntimePrompt().value).not.toContain('base.prompt.speech-tags')
  })

  it('follows a change of the speech provider', () => {
    selectSpeechProvider('openai-compatible-audio-speech', { model: 'irodori-tts' })
    const prompt = useAiriRuntimePrompt()
    expect(prompt.value).toContain('base.prompt.speech-tags')

    useSpeechStore().activeSpeechProvider = 'speech-noop'

    expect(prompt.value).not.toContain('base.prompt.speech-tags')
  })
})
