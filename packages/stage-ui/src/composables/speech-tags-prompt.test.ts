import locales from '@proj-airi/i18n/locales'

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'

const scopedTagNames = ['soft', 'whisper', 'slow', 'fast', 'forceful', 'emphasis', 'stress']

/** Renders the prompt section with the same vue-i18n settings that the apps use. */
function renderSpeechTagsPrompt(locale: 'en' | 'ja') {
  const i18n = createI18n({ legacy: false, locale, fallbackLocale: 'en', messages: locales })
  return i18n.global.t('base.prompt.speech-tags')
}

describe('speech tag prompt', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each(['en', 'ja'] as const)('carries every instruction in %s', (locale) => {
    const prompt = renderSpeechTagsPrompt(locale)

    // The tag examples stay English in every locale.
    expect(prompt).toContain('[cheerful, animated]')
    expect(prompt).toContain('[soft breathy giggle]')
    expect(prompt).toContain('[pause]')
    for (const name of scopedTagNames)
      expect(prompt).toContain(name)
    expect(prompt).toContain('<whisper>')
    expect(prompt).toContain('</whisper>')
    // The section tells the model to use speech tags and ACT control tokens together.
    expect(prompt).toContain('ACT')
  })

  it.each(['en', 'ja'] as const)('lists exactly the seven scoped tags in %s', (locale) => {
    expect(renderSpeechTagsPrompt(locale)).toContain(scopedTagNames.join(', '))
  })

  it('keeps an example that has an ACT token, an acting tag, a sound tag, and a scoped tag', () => {
    for (const locale of ['en', 'ja'] as const) {
      const prompt = renderSpeechTagsPrompt(locale)
      const example = prompt.split('\n').find(line => line.includes('<|ACT'))

      expect(example).toBeDefined()
      expect(example).toContain('[cheerful, animated]')
      expect(example).toContain('[soft breathy giggle]')
      expect(example).toMatch(/<emphasis>.+<\/emphasis>/)
    }
  })

  it.each(['en', 'ja'] as const)('does not make vue-i18n warn about HTML in %s', (locale) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    renderSpeechTagsPrompt(locale)

    expect(warn).not.toHaveBeenCalled()
  })

  it('falls back to English for a locale that has no section of its own', () => {
    const i18n = createI18n({ legacy: false, locale: 'xx', fallbackLocale: 'en', messages: locales })

    expect(i18n.global.t('base.prompt.speech-tags')).toBe(renderSpeechTagsPrompt('en'))
  })
})
