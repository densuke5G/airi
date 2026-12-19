import type { ChatHistoryReplyPayload } from './reply'

import { describe, expect, it } from 'vitest'

import { getChatReplyPreview, isChatReplyTargetMessage, normalizeChatReplyPreview } from './reply'

describe('chat reply composition', () => {
  const taggedTarget: ChatHistoryReplyPayload = {
    label: 'AIRI',
    message: { role: 'assistant', content: '[cheerful] こんにちは <whisper>ひみつ</whisper> [pause]. [docs](https://example.com)', slices: [], tool_results: [] },
  }

  it('keeps speech tags in the reply preview unless the caller hides them', () => {
    expect(getChatReplyPreview(taggedTarget)).toBe('[cheerful] こんにちは <whisper>ひみつ</whisper> [pause]. [docs](https://example.com)')
  })

  it('hides speech tags from the reply preview when asked', () => {
    expect(getChatReplyPreview(taggedTarget, true)).toBe('こんにちは ひみつ. [docs](https://example.com)')
  })

  it('normalizes a multi-line message for the compact reply preview', () => {
    expect(normalizeChatReplyPreview('  First line\n\nSecond   line  ')).toBe('First line Second line')
  })

  it('matches reply targets by message id and object identity', () => {
    const message: ChatHistoryReplyPayload['message'] = { role: 'user', content: 'hello' }
    const target: ChatHistoryReplyPayload = { label: 'You', message }

    expect(isChatReplyTargetMessage(target, message)).toBe(true)
    expect(isChatReplyTargetMessage(target, { role: 'user', content: 'hello' })).toBe(false)

    const identifiedTarget: ChatHistoryReplyPayload = {
      label: 'AIRI',
      message: { id: 'assistant-1', role: 'assistant', content: 'hello', slices: [], tool_results: [] },
    }
    expect(isChatReplyTargetMessage(identifiedTarget, {
      id: 'assistant-1',
      role: 'assistant',
      content: 'updated',
      slices: [],
      tool_results: [],
    })).toBe(true)
  })
})
