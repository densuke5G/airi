import type { UnElevenLabsOptions } from 'unspeech'

import type { AiriCard } from '../../types/airiCard'

import { createSpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'
import { generateSpeech } from '@xsai/generate-speech'
import { describe, expect, it } from 'vitest'

import { isIrodoriSpeech, resolveIrodoriSpeechProvider, resolveStyleCaption } from './irodori'

const irodoriConfig = { model: 'irodori-tts', voice: 'default' }

function createCard(styleCaption?: string): AiriCard {
  return {
    name: 'Test card',
    version: '1.0.0',
    greetings: [],
    messageExample: [],
    extensions: {
      airi: {
        modules: {
          consciousness: { provider: '', model: '' },
          vision: { provider: '', model: '' },
          speech: { provider: '', model: '', voice_id: '', ...(styleCaption === undefined ? {} : { style_caption: styleCaption }) },
        },
        agents: {},
      },
    },
  }
}

/**
 * Sends one speech request through a provider and returns what the server receives.
 */
async function captureSpeechRequest(provider: ReturnType<typeof createProvider>, model: string) {
  const requests: Array<{ url: string, body: Record<string, unknown> }> = []
  const capturingProvider = {
    speech: (selectedModel: string, options?: UnElevenLabsOptions) => ({
      ...provider.speech(selectedModel, options),
      fetch: async (input: URL | RequestInfo, init?: RequestInit) => {
        requests.push({ url: String(input), body: JSON.parse(String(init?.body)) as Record<string, unknown> })
        return new Response(new ArrayBuffer(8))
      },
    }),
  }
  await generateSpeech({ ...capturingProvider.speech(model), input: '[cheerful] こんにちは。', voice: 'default' })
  return requests
}

function createProvider() {
  return createSpeechProviderWithExtraOptions<string, UnElevenLabsOptions>({ baseURL: 'http://localhost:8088/v1/' })
}

describe('isIrodoriSpeech', () => {
  it('accepts the OpenAI-compatible provider that is set to the Irodori-TTS model', () => {
    expect(isIrodoriSpeech('openai-compatible-audio-speech', irodoriConfig)).toBe(true)
  })

  it.each([
    ['another model', 'openai-compatible-audio-speech', { model: 'tts-1' }],
    ['no config', 'openai-compatible-audio-speech', undefined],
    ['another provider', 'openai-audio-speech', irodoriConfig],
    ['no provider', undefined, irodoriConfig],
  ])('rejects %s', (_name, providerId, config) => {
    expect(isIrodoriSpeech(providerId, config)).toBe(false)
  })
})

describe('resolveStyleCaption', () => {
  it('returns the caption of the card', () => {
    expect(resolveStyleCaption(createCard('落ち着いた声で、ゆっくり話す。'))).toBe('落ち着いた声で、ゆっくり話す。')
  })

  it('does not keep the blanks around a caption', () => {
    expect(resolveStyleCaption(createCard('  calm and soft \n'))).toBe('calm and soft')
  })

  it.each([
    ['an empty caption', createCard('')],
    ['a caption of blanks', createCard('  \n ')],
    ['a card without a caption', createCard()],
    ['no card', undefined],
  ])('returns nothing for %s', (_name, card) => {
    expect(resolveStyleCaption(card)).toBeUndefined()
  })
})

describe('speech request body for Irodori-TTS', () => {
  it('sends the Style caption inside the irodori object', async () => {
    const provider = resolveIrodoriSpeechProvider(createProvider(), {
      providerId: 'openai-compatible-audio-speech',
      providerConfig: irodoriConfig,
      card: createCard('落ち着いた声で、ゆっくり話す。'),
    })

    const [request] = await captureSpeechRequest(provider, 'irodori-tts')

    expect(request.url).toBe('http://localhost:8088/v1/audio/speech')
    expect(request.body).toMatchObject({
      model: 'irodori-tts',
      input: '[cheerful] こんにちは。',
      irodori: { chunking_enabled: false, style_caption: '落ち着いた声で、ゆっくり話す。' },
    })
  })

  it('never sends the v4 caption field', async () => {
    const provider = resolveIrodoriSpeechProvider(createProvider(), {
      providerId: 'openai-compatible-audio-speech',
      providerConfig: irodoriConfig,
      card: createCard('落ち着いた声で、ゆっくり話す。'),
    })

    const [request] = await captureSpeechRequest(provider, 'irodori-tts')

    expect(request.body).not.toHaveProperty('caption')
    expect(request.body.irodori).not.toHaveProperty('caption')
  })

  it.each([
    ['an empty caption', createCard('')],
    ['a caption of blanks', createCard('   ')],
    ['a card without a caption', createCard()],
    ['no card', undefined],
  ])('keeps chunking off and sends no caption for %s', async (_name, card) => {
    const provider = resolveIrodoriSpeechProvider(createProvider(), {
      providerId: 'openai-compatible-audio-speech',
      providerConfig: irodoriConfig,
      card,
    })

    const [request] = await captureSpeechRequest(provider, 'irodori-tts')

    expect(request.body.irodori).toEqual({ chunking_enabled: false })
  })
})

describe('speech request body for other providers', () => {
  it.each([
    ['another model on the same provider', 'openai-compatible-audio-speech', { model: 'tts-1' }],
    ['another provider', 'openai-audio-speech', { model: 'irodori-tts' }],
  ])('does not change the request for %s', async (_name, providerId, providerConfig) => {
    const base = createProvider()
    const provider = resolveIrodoriSpeechProvider(base, {
      providerId,
      providerConfig,
      card: createCard('落ち着いた声で、ゆっくり話す。'),
    })

    expect(provider).toBe(base)

    const [request] = await captureSpeechRequest(provider, 'tts-1')

    expect(request.body).not.toHaveProperty('irodori')
    expect(request.body).not.toHaveProperty('caption')
    expect(JSON.stringify(request.body)).not.toContain('style_caption')
  })
})
