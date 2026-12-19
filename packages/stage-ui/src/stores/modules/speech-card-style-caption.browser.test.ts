import en from '@proj-airi/i18n/locales/en'

import { PiniaColada } from '@pinia/colada'
import { MotionPlugin } from '@vueuse/motion'
import { createPinia, disposePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import { createMemoryHistory, createRouter } from 'vue-router'

import CardEditor from '../../../../stage-pages/src/pages/settings/airi-card/components/CardEditor.vue'

import { useProviderConfigStore } from '../providers/config'
import { useAiriCardStore } from './airi-card'
import { useSpeechStore } from './speech'

const provider = 'openai-compatible-audio-speech'
const caption = '落ち着いた女性の声で、ゆっくり話す。'
const cleanups: Array<() => void | Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse())
    await cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

/**
 * Waits until the work that a store started in the background is done.
 * The speech store routes its voice selection after a microtask, and Pinia throws when it is disposed by then.
 */
async function settleStores() {
  await nextTick()
  await new Promise(resolve => setTimeout(resolve, 0))
}

/** Mounts the real card editor with one Irodori-TTS card and returns the handles that a test needs. */
async function mountEditor(styleCaption?: string) {
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], data: [] })))
  const pinia = createPinia()
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
  const cardId = ref('')
  const container = document.createElement('div')
  document.body.append(container)
  const app = createApp({ setup() {
    useSpeechStore()
    return () => h(CardEditor, { cardId: cardId.value, initialSection: 'modules' })
  } })
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: CardEditor }] })
  app.use(pinia).use(PiniaColada).use(MotionPlugin).use(i18n).use(router).mount(container)
  cleanups.push(async () => {
    app.unmount()
    await settleStores()
    disposePinia(pinia)
    container.remove()
  })
  await router.push('/')
  await router.isReady()

  useProviderConfigStore(pinia).ensureProvider(provider, provider, { apiKey: 'local-test', baseUrl: 'https://voices.invalid/v1/' })
  await useSpeechStore(pinia).selectProviderModel(provider, 'irodori-tts', 'global-voice')
  const cards = useAiriCardStore(pinia)
  await cards.initialize()
  const id = await cards.addCard({
    name: 'Caption card',
    version: '1.0',
    description: 'Test companion',
    extensions: { airi: { modules: { speech: { provider, model: 'irodori-tts', voice_id: 'KonomiKohara', ...(styleCaption === undefined ? {} : { style_caption: styleCaption }) } } } },
  }, 'scratch')
  cardId.value = id

  const field = () => container.querySelector<HTMLTextAreaElement>('[data-testid="card-speech-style-caption"] textarea')
  await vi.waitFor(() => expect(field()).not.toBeNull())

  return {
    cards,
    id,
    field,
    description: i18n.global.t('settings.pages.card.speech.style-caption-description'),
    /** Types into the Style caption field the way a person does, then presses Save. */
    async editAndSave(value: string) {
      const textarea = field()!
      textarea.value = value
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
      const save = Array.from(container.querySelectorAll('button')).find(button => button.textContent?.trim() === i18n.global.t('settings.pages.card.save'))!
      save.click()
    },
  }
}

it('shows the saved Style caption in a multi-line field with its description', async () => {
  const editor = await mountEditor(caption)

  await vi.waitFor(() => expect(editor.field()?.value).toBe(caption))
  const section = editor.field()!.closest('[data-testid="card-speech-style-caption"]')!
  expect(editor.description).toContain('Irodori-TTS v5')
  expect(section.textContent).toContain(editor.description)
})

it('shows an empty field for a card that has no Style caption', async () => {
  const editor = await mountEditor()

  await vi.waitFor(() => expect(editor.field()?.value).toBe(''))
})

it('saves an edited Style caption on the card and keeps it after a reload', async () => {
  const editor = await mountEditor()

  await editor.editAndSave(caption)

  await vi.waitFor(() => expect(editor.cards.getCard(editor.id)?.extensions.airi.modules.speech.style_caption).toBe(caption))
  const reloadedPinia = createPinia()
  const reloadedApp = createApp({ setup() {
    useSpeechStore()
    useAiriCardStore()
    return () => null
  } }).use(reloadedPinia).use(PiniaColada).use(createI18n({ legacy: false, locale: 'en', messages: { en } }))
  reloadedApp.mount(document.createElement('div'))
  cleanups.push(async () => {
    reloadedApp.unmount()
    await settleStores()
    disposePinia(reloadedPinia)
  })
  const reloadedCards = useAiriCardStore(reloadedPinia)
  await reloadedCards.initialize()
  expect(reloadedCards.getCard(editor.id)?.extensions.airi.modules.speech.style_caption).toBe(caption)
})

it('removes the key from the card when the field is cleared', async () => {
  const editor = await mountEditor(caption)
  await vi.waitFor(() => expect(editor.field()?.value).toBe(caption))

  await editor.editAndSave('  ')

  await vi.waitFor(() => expect(editor.cards.getCard(editor.id)?.extensions.airi.modules.speech).not.toHaveProperty('style_caption'))
  expect(editor.cards.getCard(editor.id)?.extensions.airi.modules.speech.voice_id).toBe('KonomiKohara')
})
