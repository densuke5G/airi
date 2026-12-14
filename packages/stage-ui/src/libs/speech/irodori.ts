import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { AiriCard } from '../../types/airiCard'

/** Provider id of the OpenAI-compatible speech provider that fronts the Irodori-TTS server. */
export const IRODORI_SPEECH_PROVIDER_ID = 'openai-compatible-audio-speech'

/** Model name that marks the OpenAI-compatible speech provider as an Irodori-TTS server. */
export const IRODORI_SPEECH_MODEL = 'irodori-tts'

/**
 * Tells whether the active speech provider is an Irodori-TTS server.
 *
 * Use when:
 * - A feature is only valid for Irodori-TTS v5, such as speech tags and the Style caption.
 *
 * Expects:
 * - `providerConfig` is the saved configuration of the provider with id `providerId`.
 */
export function isIrodoriSpeech(providerId: string | undefined, providerConfig: Record<string, unknown> | undefined): boolean {
  return providerId === IRODORI_SPEECH_PROVIDER_ID && providerConfig?.model === IRODORI_SPEECH_MODEL
}

/**
 * Reads the Style caption of a card.
 *
 * Returns:
 * - The caption when it holds text other than blanks, otherwise `undefined`.
 */
export function resolveStyleCaption(card: Pick<AiriCard, 'extensions'> | undefined): string | undefined {
  const caption = card?.extensions?.airi?.modules?.speech?.style_caption
  return caption?.trim() ? caption.trim() : undefined
}

/**
 * Adds the Irodori-TTS options to every speech request of a provider.
 *
 * The server splits long text by itself unless `chunking_enabled` is false. AIRI splits the text before the
 * request, so the option is always false. `style_caption` goes into the request body only when it has text.
 * The v4 `caption` field is never sent.
 */
export function withIrodoriSpeechOptions<TOptions>(
  provider: SpeechProviderWithExtraOptions<string, TOptions>,
  styleCaption: string | undefined,
): SpeechProviderWithExtraOptions<string, TOptions> {
  return {
    ...provider,
    speech: (model, options) => ({
      ...provider.speech(model, options),
      irodori: {
        chunking_enabled: false,
        ...(styleCaption ? { style_caption: styleCaption } : {}),
      },
    }),
  }
}

/**
 * Picks the provider that a speech request goes through.
 *
 * Returns:
 * - The provider with the Irodori-TTS options when the active speech provider is an Irodori-TTS server.
 * - The same provider object for every other speech provider, so their requests do not change.
 */
export function resolveIrodoriSpeechProvider<TOptions>(
  provider: SpeechProviderWithExtraOptions<string, TOptions>,
  context: {
    providerId: string | undefined
    providerConfig: Record<string, unknown> | undefined
    card: Pick<AiriCard, 'extensions'> | undefined
  },
): SpeechProviderWithExtraOptions<string, TOptions> {
  if (!isIrodoriSpeech(context.providerId, context.providerConfig))
    return provider

  return withIrodoriSpeechOptions(provider, resolveStyleCaption(context.card))
}
