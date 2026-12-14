import type { ChatAssistantMessage } from '../../../../types/chat'

import en from '@proj-airi/i18n/locales/en'

import { createPinia, disposePinia } from 'pinia'
import { afterEach, describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-vue'
import { userEvent } from 'vitest/browser'
import { createI18n } from 'vue-i18n'

import AssistantItem from './assistant-item.vue'
import ReplyQuote from './reply-quote.vue'

import { useProviderConfigStore } from '../../../../stores/providers/config'

const stores: ReturnType<typeof createPinia>[] = []
const views: { unmount: () => void }[] = []
afterEach(() => {
  // Unmount first, so that no component reads a store after its Pinia is gone.
  for (const view of views.splice(0))
    view.unmount()
  for (const pinia of stores.splice(0))
    disposePinia(pinia)
  localStorage.clear()
})

const taggedText = '[cheerful, animated] こんにちは。<whisper>ひみつだよ</whisper> [soft breathy giggle] [docs](https://example.com/docs) と [ここだけ] と - [x] 済み'

function createMessage(text: string): ChatAssistantMessage {
  return { role: 'assistant', content: text, tool_results: [], slices: [{ type: 'text', text }] }
}

/** Opens the real action menu of the message with a right click, picks Copy, and reads the clipboard. */
async function copyFromMenu(view: ReturnType<typeof renderMessage>) {
  await userEvent.click(view.getByText('こんにちは', { exact: false }), { button: 'right' })
  await userEvent.click(view.getByRole('menuitem', { name: 'Copy' }))
  return navigator.clipboard.readText()
}

/** Mounts the global plugins with the speech provider that a test picks. */
function createGlobal(speech: { provider: string, model: string }) {
  localStorage.clear()
  localStorage.setItem('settings/speech/active-provider', speech.provider)
  const pinia = createPinia()
  stores.push(pinia)
  useProviderConfigStore(pinia).ensureProvider(speech.provider, 'openai-compatible-audio-speech', { model: speech.model })
  return { plugins: [pinia, createI18n({ legacy: false, locale: 'en', messages: { en } })] }
}

function track<View extends { unmount: () => void }>(view: View): View {
  views.push(view)
  return view
}

/** Renders one assistant message with the speech provider that a test picks. */
function renderMessage(message: ChatAssistantMessage, speech: { provider: string, model: string }) {
  return track(render(AssistantItem, { props: { label: 'AIRI', message }, global: createGlobal(speech) }))
}

describe('speech tags in an assistant message', () => {
  it('hides speech tags from the bubble and the copy text when Irodori-TTS speaks', async () => {
    const view = renderMessage(createMessage(taggedText), { provider: 'openai-compatible-audio-speech', model: 'irodori-tts' })

    await expect.element(view.getByText('こんにちは。ひみつだよ', { exact: false })).toBeVisible()
    const text = view.container.textContent ?? ''
    expect(text).not.toContain('[cheerful')
    expect(text).not.toContain('<whisper>')
    expect(text).not.toContain('[soft breathy giggle]')
    expect(await copyFromMenu(view)).toBe('こんにちは。ひみつだよ [docs](https://example.com/docs) と [ここだけ] と - [x] 済み')
  })

  it('keeps links, checkboxes, and Japanese brackets visible', async () => {
    const view = renderMessage(createMessage(taggedText), { provider: 'openai-compatible-audio-speech', model: 'irodori-tts' })

    await expect.element(view.getByRole('link', { name: 'docs' })).toBeVisible()
    expect(view.container.textContent).toContain('[ここだけ]')
  })

  it('shows the text as it is when another speech model is active', async () => {
    const view = renderMessage(createMessage(taggedText), { provider: 'openai-compatible-audio-speech', model: 'tts-1' })

    await expect.element(view.getByText('[cheerful, animated]', { exact: false })).toBeVisible()
    expect(view.container.textContent).toContain('[soft breathy giggle]')
    expect(await copyFromMenu(view)).toBe(taggedText)
  })

  it('leaves the stored message with its tags', async () => {
    const message = createMessage(taggedText)
    const view = renderMessage(message, { provider: 'openai-compatible-audio-speech', model: 'irodori-tts' })

    await expect.element(view.getByText('こんにちは。ひみつだよ', { exact: false })).toBeVisible()
    expect(message).toEqual(createMessage(taggedText))
  })
})

describe('speech tags in a reply quote', () => {
  const target = { label: 'AIRI', message: createMessage('[cheerful] こんにちは <whisper>ひみつ</whisper> [pause]. また明日') }

  it('hides speech tags from the quoted text when Irodori-TTS speaks', async () => {
    const view = track(render(ReplyQuote, {
      props: { target },
      global: createGlobal({ provider: 'openai-compatible-audio-speech', model: 'irodori-tts' }),
    }))

    await expect.element(view.getByText('こんにちは ひみつ. また明日')).toBeVisible()
  })

  it('shows the quoted text as it is when another speech model is active', async () => {
    const view = track(render(ReplyQuote, {
      props: { target },
      global: createGlobal({ provider: 'openai-compatible-audio-speech', model: 'tts-1' }),
    }))

    await expect.element(view.getByText('[cheerful] こんにちは <whisper>ひみつ</whisper> [pause]. また明日')).toBeVisible()
  })
})
