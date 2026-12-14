import type { Card } from '@proj-airi/ccc'

import type { AiriExtension } from '../types/airiCard'

import { describe, expect, it } from 'vitest'

import { applyAiriCardEditorModules, getAiriCardEditorModuleSettings, safeParseAiriCardDraft } from './airi-card-editor'

describe('airi card editor validation', () => {
  // https://github.com/moeru-ai/airi/issues/2108
  it('preserves display text and accepts optional empty fields for Issue #2108', () => {
    // ROOT CAUSE:
    //
    // The creation dialog normalized every input event and treated optional
    // CCv3 text fields as required. Multi-word names were rewritten while
    // otherwise valid minimal cards could not be saved.
    //
    // We fixed this by preserving draft input and normalizing only required
    // boundary fields through the shared Valibot schema.
    const result = safeParseAiriCardDraft({
      ...createCard(),
      name: '  ReLU Chan  ',
      description: '',
      personality: '',
      scenario: '',
      systemPrompt: '',
      postHistoryInstructions: '',
    }, '{ "steps": 12 }')

    expect(result.success).toBe(true)
    if (!result.success)
      return

    expect(result.output.card.name).toBe('ReLU Chan')
    expect(result.output.card.description).toBe('')
    expect(result.output.card.personality).toBe('')
    expect(result.output.card.scenario).toBe('')
    expect(result.output.card.systemPrompt).toBe('')
    expect(result.output.card.postHistoryInstructions).toBe('')
    expect(result.output.artistryOptions).toEqual({ steps: 12 })
  })

  // https://github.com/moeru-ai/airi/issues/2108
  it('rejects invalid required fields and Artistry JSON for Issue #2108', () => {
    expect(safeParseAiriCardDraft({ ...createCard(), name: '   ' }, '{}')).toEqual({
      success: false,
      error: 'name',
    })
    expect(safeParseAiriCardDraft({ ...createCard(), version: 'v1' }, '{}')).toEqual({
      success: false,
      error: 'version',
    })
    expect(safeParseAiriCardDraft(createCard(), '[]')).toEqual({
      success: false,
      error: 'invalid_artistry_json',
    })
    expect(safeParseAiriCardDraft(createCard(), '{')).toEqual({
      success: false,
      error: 'invalid_artistry_json',
    })
  })

  it('treats blank Artistry options as absent', () => {
    const result = safeParseAiriCardDraft(createCard(), '   ')

    expect(result.success).toBe(true)
    if (!result.success)
      return

    expect(result.output.artistryOptions).toBeUndefined()
  })

  it('keeps empty uploaded-card module fields inherited when saved', () => {
    // ROOT CAUSE:
    //
    // The editor replaced empty uploaded-card fields with the current global
    // settings during initialization. Saving an unrelated change then stored
    // these values as card overrides.
    //
    // We fixed this by keeping empty module fields in the editor state. The
    // saved card keeps these fields empty, so they inherit global settings.
    const uploadedCard: Card = {
      ...createCard(),
      description: 'Imported card',
      extensions: {
        airi: {
          modules: {
            consciousness: { provider: '', model: '' },
            vision: { provider: '', model: '' },
            speech: { provider: '', model: '', voice_id: '' },
            displayModelId: '',
          },
          agents: {},
        },
      },
    }

    const moduleSettings = getAiriCardEditorModuleSettings(uploadedCard)
    const savedCard = applyAiriCardEditorModules({
      ...uploadedCard,
      description: 'Edited imported card',
    }, {
      ...moduleSettings,
      artistry: {
        provider: '',
        model: '',
        promptPrefix: '',
        widgetInstruction: '',
        spawnMode: 'bg_widget',
        options: undefined,
        autonomousEnabled: false,
        autonomousThreshold: 70,
      },
    })

    expect(savedCard.description).toBe('Edited imported card')
    expect(savedCard.extensions.airi.modules.consciousness).toEqual({ provider: '', model: '' })
    expect(savedCard.extensions.airi.modules.vision).toEqual({ provider: '', model: '' })
    expect(savedCard.extensions.airi.modules.speech).toMatchObject({ provider: '', model: '', voice_id: '' })
    expect(savedCard.extensions.airi.modules.displayModelId).toBe('')
  })

  it('preserves AIRI extension fields that are not editable in the form', () => {
    // ROOT CAUSE:
    //
    // Saving rebuilt `extensions.airi.modules` from the visible form and reset `agents`.
    // An unrelated edit lost hidden settings, such as body models and agent prompts.
    //
    // We fix this by patching only the editor fields over the existing extension.
    const existing: AiriExtension = {
      modules: {
        consciousness: { provider: 'old-chat', model: 'old-chat-model' },
        vision: { provider: 'old-vision', model: 'old-vision-model' },
        speech: {
          provider: 'old-speech',
          model: 'old-speech-model',
          voice_id: 'old-voice',
          pitch: 1.2,
          rate: 0.9,
          ssml: true,
          language: 'ja',
        },
        vrm: { source: 'url', url: 'https://example.com/avatar.vrm' },
        live2d: { source: 'file', file: 'models/avatar.model3.json' },
        displayModelId: 'old-display-model',
        activeBackgroundId: 'background-1',
        artistry: {
          enabled: true,
          provider: 'old-artistry',
          model: 'old-artistry-model',
          workflowId: 'workflow-1',
          autonomousTarget: 'user',
        },
      },
      agents: {
        minecraft: { prompt: 'Keep building.', enabled: true },
      },
    }

    const result = applyAiriCardEditorModules({
      ...createCard(),
      extensions: {
        thirdParty: { keep: true },
        airi: {
          ...existing,
          futureRootField: { keep: true },
        },
      },
    }, {
      consciousness: { provider: 'new-chat', model: 'new-chat-model' },
      vision: { provider: 'new-vision', model: 'new-vision-model' },
      speech: { provider: 'new-speech', model: 'new-speech-model', voice_id: 'new-voice' },
      displayModelId: 'new-display-model',
      artistry: {
        provider: 'new-artistry',
        model: 'new-artistry-model',
        promptPrefix: 'portrait',
        widgetInstruction: 'Use the image widget.',
        spawnMode: 'widget',
        options: { steps: 12 },
        autonomousEnabled: true,
        autonomousThreshold: 80,
      },
    })

    const extension = result.extensions.airi

    expect(result.extensions.thirdParty).toEqual({ keep: true })
    expect(extension).toHaveProperty('futureRootField', { keep: true })
    expect(extension.modules.consciousness).toEqual({ provider: 'new-chat', model: 'new-chat-model' })
    expect(extension.modules.vision).toEqual({ provider: 'new-vision', model: 'new-vision-model' })
    expect(extension.modules.speech).toEqual({
      provider: 'new-speech',
      model: 'new-speech-model',
      voice_id: 'new-voice',
      pitch: 1.2,
      rate: 0.9,
      ssml: true,
      language: 'ja',
    })
    expect(extension.modules.vrm).toEqual(existing.modules.vrm)
    expect(extension.modules.live2d).toEqual(existing.modules.live2d)
    expect(extension.modules.displayModelId).toBe('new-display-model')
    expect(extension.modules.activeBackgroundId).toBe('background-1')
    expect(extension.modules.artistry).toEqual({
      enabled: true,
      provider: 'new-artistry',
      model: 'new-artistry-model',
      promptPrefix: 'portrait',
      workflowId: 'workflow-1',
      widgetInstruction: 'Use the image widget.',
      spawnMode: 'widget',
      options: { steps: 12 },
      autonomousEnabled: true,
      autonomousThreshold: 80,
      autonomousTarget: 'user',
    })
    expect(extension.agents).toEqual(existing.agents)
  })

  describe('style caption', () => {
    const caption = '落ち着いた女性の声で、ゆっくり話す。'

    function createCardWithSpeech(speech: Partial<AiriExtension['modules']['speech']> = {}): Card {
      return {
        ...createCard(),
        extensions: {
          airi: {
            modules: {
              consciousness: { provider: '', model: '' },
              vision: { provider: '', model: '' },
              speech: { provider: 'openai-compatible-audio-speech', model: 'irodori-tts', voice_id: 'default', ...speech },
            },
            agents: {},
          },
        },
      }
    }

    function applyEdit(card: Card, speech: ReturnType<typeof getAiriCardEditorModuleSettings>['speech']) {
      return applyAiriCardEditorModules(card, {
        ...getAiriCardEditorModuleSettings(card),
        speech,
        artistry: {
          provider: '',
          model: '',
          promptPrefix: '',
          widgetInstruction: '',
          spawnMode: 'bg_widget',
          options: undefined,
          autonomousEnabled: false,
          autonomousThreshold: 70,
        },
      })
    }

    it('reads the saved caption into the editor', () => {
      expect(getAiriCardEditorModuleSettings(createCardWithSpeech({ style_caption: caption })).speech.style_caption).toBe(caption)
    })

    it('reads an empty caption from a card that has none', () => {
      expect(getAiriCardEditorModuleSettings(createCardWithSpeech()).speech.style_caption).toBe('')
      expect(getAiriCardEditorModuleSettings(createCard()).speech.style_caption).toBe('')
    })

    it('saves the edited caption with the other speech settings', () => {
      const card = createCardWithSpeech()
      const speech = { ...getAiriCardEditorModuleSettings(card).speech, style_caption: caption }

      const saved = applyEdit(card, speech)

      expect(saved.extensions.airi.modules.speech).toEqual({
        provider: 'openai-compatible-audio-speech',
        model: 'irodori-tts',
        voice_id: 'default',
        style_caption: caption,
      })
    })

    it('keeps the caption when the card is edited again without a change', () => {
      const card = createCardWithSpeech({ style_caption: caption })

      const saved = applyEdit(card, getAiriCardEditorModuleSettings(card).speech)

      expect(saved.extensions.airi.modules.speech.style_caption).toBe(caption)
    })

    it.each([
      ['an empty value', ''],
      ['blanks', '  \n '],
    ])('removes the key when the edited value is %s', (_name, value) => {
      const card = createCardWithSpeech({ style_caption: caption })
      const speech = { ...getAiriCardEditorModuleSettings(card).speech, style_caption: value }

      const saved = applyEdit(card, speech)

      expect(saved.extensions.airi.modules.speech).not.toHaveProperty('style_caption')
    })

    it('does not add the key to a card that never had a caption', () => {
      const card = createCardWithSpeech()

      const saved = applyEdit(card, getAiriCardEditorModuleSettings(card).speech)

      expect(saved.extensions.airi.modules.speech).not.toHaveProperty('style_caption')
    })

    it('survives a JSON round trip of the saved card', () => {
      const card = createCardWithSpeech()
      const saved = applyEdit(card, { ...getAiriCardEditorModuleSettings(card).speech, style_caption: caption })

      const reloaded = JSON.parse(JSON.stringify(saved)) as Card

      expect(getAiriCardEditorModuleSettings(reloaded).speech.style_caption).toBe(caption)
    })
  })
})

function createCard(): Card {
  return {
    name: 'ReLU',
    version: '1.0',
    greetings: [],
    messageExample: [],
  }
}
