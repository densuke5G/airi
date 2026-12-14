// packages/pipelines-audio/src/processors/tts-chunker.test.ts

import type { TtsInputChunk } from './tts-chunker'

import { describe, expect, it } from 'vitest'

import { chunkTtsInput, createTtsSegmentStream, isProbablyAngleTag, processNarrative, TTS_SPECIAL_TOKEN } from './tts-chunker'

async function collectChunkText(input: string) {
  const chunks: string[] = []

  for await (const chunk of chunkTtsInput(input))
    chunks.push(chunk.text)

  return chunks
}

async function collectChunks(text: string): Promise<TtsInputChunk[]> {
  const chunks: TtsInputChunk[] = []
  for await (const chunk of chunkTtsInput(text))
    chunks.push(chunk)
  return chunks
}

describe('chunkTtsInput boost', () => {
  // ROOT CAUSE:
  //
  // Boost chunks ended at any soft punctuation regardless of length, so "嗯，那就好，" became
  // "嗯，" plus "那就好，". A TTS request costs the same however short its text, so those
  // fragments delayed the audio boost exists to bring forward.
  it('does not yield boost fragments shorter than the minimum word count', async () => {
    const chunks = await collectChunks('嗯，那就好，听你说没事我心里就踏实了。倒是你，现在都两点了，')

    expect(chunks[0]?.text).not.toBe('嗯，')
    expect(chunks[0]?.text.startsWith('嗯，那就好，')).toBe(true)
    for (const chunk of chunks.filter(chunk => chunk.reason === 'boost'))
      expect(chunk.words).toBeGreaterThanOrEqual(4)
  })

  it('still yields a long opening clause early at soft punctuation', async () => {
    const chunks = await collectChunks('I really want to tell you something, and then I will say more.')

    expect(chunks[0]).toMatchObject({ text: 'I really want to tell you something,', reason: 'boost' })
  })
})

describe('tTS Chunker Logic Cleanup', () => {
  describe('isProbablyAngleTag Heuristics', () => {
    it('should identify narrative tags', () => {
      expect(isProbablyAngleTag(0, '<sigh>')).toBe(true)
    })

    it('should skip code patterns like generics', () => {
      expect(isProbablyAngleTag(4, 'List<String>')).toBe(false)
      expect(isProbablyAngleTag(1, 'x<y')).toBe(false)
    })
  })

  describe('processNarrative Function', () => {
    const options = { stripNarrative: true }

    it('should strip standard bracketed narrative', () => {
      expect(processNarrative('Hello [sighs] world', options)).toBe('Hello  world')
      expect(processNarrative('<<tag>>', options)).toBe('')
    })

    it('should restore stripping for CJK brackets', () => {
      expect(processNarrative('你好（叹气）世界', options)).toBe('你好世界')
      expect(processNarrative('【动作】你好', options)).toBe('你好')
    })

    it('should fix asterisk bullet leakage', () => {
      expect(processNarrative('* item 1', options)).toBe('* item 1')
      expect(processNarrative('*bold text*', options)).toBe('')
      expect(processNarrative('a*b', options)).toBe('a*b')
    })

    it('should handle complex nesting correctly', () => {
      expect(processNarrative('Normal (nested [action]) text', options)).toBe('Normal  text')
    })

    it('should handle open bracket correctly', () => {
      expect(processNarrative('Version (beta', options)).toBe('Version (beta')
    })

    it('should handle valid narrative tag', () => {
      expect(processNarrative('Hello,<laugh>', options)).toBe('Hello,')
      expect(processNarrative('Hello<laugh>', options)).toBe('Hello')
      expect(processNarrative('<laughs>Hello', options)).toBe('Hello')
      expect(processNarrative('Hello<laughs>', options)).toBe('Hello')
      expect(processNarrative('你好<laughs>', options)).toBe('你好')
      expect(processNarrative('List<T>', options)).toBe('List<T>')
    })

    it('should preserve code literals in keepNarrativeText mode', () => {
      const keepOptions = { stripNarrative: true, keepNarrativeText: true }
      expect(processNarrative('Value is List<String> [action]', keepOptions)).toContain('List<String>')
      expect(processNarrative('x < y (sigh)', keepOptions)).toContain('x < y')
      expect(processNarrative('price<limit', keepOptions)).toContain('price<limit')
    })

    it('should be case-insensitive for narrative tags', () => {
      const options = { stripNarrative: true }
      expect(processNarrative('Hello<LAUGHs>', options)).toBe('Hello')
      expect(processNarrative('abc<Action>', options)).toBe('abc')
      expect(processNarrative('List<String>', options)).toBe('List<String>')
    })
  })

  describe('isProbablyAngleTag Stream Prefix Handling', () => {
    it('should identify partial prefixes of narrative keywords', () => {
      expect(isProbablyAngleTag(5, 'hello<sm')).toBe(true)
      expect(isProbablyAngleTag(5, 'hello<la')).toBe(true) // laugh 的前缀
    })

    it('should not identify non-narrative prefixes as tags', () => {
      expect(isProbablyAngleTag(4, 'List<Str')).toBe(false)
    })
  })

  describe('edge Cases test', () => {
    it('should not treat single-letter operands as narrative prefixes', () => {
      expect(isProbablyAngleTag(1, 'a<b')).toBe(false)
      expect(isProbablyAngleTag(1, 'x<s')).toBe(false)
    })

    it('should support non-CJK Unicode letters as tag context', () => {
      expect(isProbablyAngleTag(4, 'café<laugh>')).toBe(true)
      expect(isProbablyAngleTag(6, 'привет<sigh>')).toBe(true)
    })
  })

  describe('chunkTtsInput grapheme preservation', () => {
    // ROOT CAUSE:
    //
    // CRLF is one grapheme cluster, but the hard punctuation set contains
    // only separate CR and LF characters. Normalize CRLF before matching
    // punctuation so Windows line endings end the chunk.
    // https://github.com/moeru-ai/airi/pull/2414
    it('treats CRLF as a hard chunk boundary (Issue #2366)', async () => {
      expect(await collectChunkText('abc\r\ndef')).toEqual(['abc', 'def'])
    })

    // ROOT CAUSE:
    //
    // `readGraphemeClusters` returns multi-code-unit grapheme strings.
    // The old `value.length > 1` guard discarded them.
    //
    // We fixed this by preserving each returned cluster.
    // This keeps Thai combining marks intact.
    //
    // https://github.com/moeru-ai/airi/issues/2366
    it('preserves Thai combining clusters while chunking (Issue #2366)', async () => {
      const input = 'ดึกป่านนี้แล้วยังจะหาเรื่องกินอีกนะคะเนี่ย!'

      const chunks = await collectChunkText(input)

      expect(chunks.join('')).toBe(input)
    })

    it('preserves emoji grapheme clusters while chunking', async () => {
      const input = '👩‍💻👍🏽!'

      const chunks = await collectChunkText(input)

      expect(chunks.join('')).toBe(input)
    })
  })
})

describe('whole response synthesis', () => {
  it('keeps clauses, sentences and special markers in one speech request', async () => {
    const meta = { streamId: 'stream', intentId: 'intent', turnId: 'turn' }
    const tokens = new ReadableStream({
      start(controller) {
        let sequence = 0
        for (const token of [
          { type: 'literal' as const, value: 'こんにちは、元気ですか？' },
          { type: 'special' as const, value: 'emotion:happy' },
          { type: 'literal' as const, value: '今日は一緒に過ごしましょう。' },
          { type: 'flush' as const },
          { type: 'literal' as const, value: '楽しみです！' },
        ]) {
          controller.enqueue({ ...meta, ...token, sequence: sequence++, createdAt: Date.now() })
        }
        controller.close()
      },
    })
    const reader = createTtsSegmentStream(tokens, meta, { wholeResponse: true }).getReader()
    const speech = await reader.read()
    expect(speech.value?.text).toBe('こんにちは、元気ですか？今日は一緒に過ごしましょう。楽しみです！')
    expect(speech.value?.turnId).toBe('turn')
    expect(speech.value?.special).toBeNull()
    const special = await reader.read()
    expect(special.value?.text).toBe('')
    expect(special.value?.special).toBe('emotion:happy')
    expect((await reader.read()).done).toBe(true)
  })

  it('does not emit speech for an empty response', async () => {
    const chunks: TtsInputChunk[] = []
    for await (const chunk of chunkTtsInput('  ', { wholeResponse: true }))
      chunks.push(chunk)
    expect(chunks).toEqual([])
  })
})

describe('sentence group synthesis', () => {
  const sentenceChunking = { minChars: 30, maxChars: 50, sentences: 2 }

  async function collect(text: string) {
    const chunks: TtsInputChunk[] = []
    for await (const chunk of chunkTtsInput(text, { sentenceChunking }))
      chunks.push(chunk)
    return chunks
  }

  it('keeps a short two-sentence reply together', async () => {
    const text = 'こんにちは、今日はいい天気ですね。ゆっくりお話ししましょう。'
    expect((await collect(text)).map(chunk => chunk.text)).toEqual([text])
  })

  it('groups sentences without splitting at commas', async () => {
    const first = 'こんにちは、今日は一緒にゆっくり過ごしましょう。作業の前に、お茶でひと息つきましょう。'
    const second = '疲れたときには、無理をせずに休んでください。話したくなったら、いつでも声をかけてくださいね。'
    expect((await collect(first + second)).map(chunk => chunk.text)).toEqual([first, second])
  })

  it('emits a long sentence at its boundary without waiting for another sentence', async () => {
    const first = '今日はあなたの作業を見守りながら、疲れたときにはいつでもお話しできるように、ここで静かに待っていますね。'
    const tail = '気軽に声をかけてね。'
    expect((await collect(first + tail)).map(chunk => chunk.text)).toEqual([first, tail])
  })

  it('keeps very short sentences together until the minimum size', async () => {
    const text = 'うん。そうだね。いいよ！一緒にゆっくりお話しして過ごしましょう。'
    expect((await collect(text)).map(chunk => chunk.text)).toEqual([text])
  })

  it('emits a sentence group before the response closes', async () => {
    const first = 'こんにちは、今日は一緒にゆっくり過ごしましょう。作業の前に、お茶でひと息つきましょう。'
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined
    const stream = new ReadableStream<Uint8Array>({
      start(value) { controller = value },
    })
    const iterator = chunkTtsInput(stream.getReader(), { sentenceChunking })
    const next = iterator.next()
    // A following grapheme lets the reader commit the final sentence mark.
    controller!.enqueue(new TextEncoder().encode(`${first}\n`))
    expect((await next).value?.text).toBe(first)
    controller!.enqueue(new TextEncoder().encode('またね。'))
    controller!.close()
    expect((await iterator.next()).value?.text).toBe('またね。')
    expect((await iterator.next()).done).toBe(true)
  })
})

describe('sentence group synthesis with speech tags', () => {
  const sentenceChunking = { minChars: 30, maxChars: 50, sentences: 2 }
  const first = 'こんにちは、今日は一緒にゆっくり過ごしましょう。作業の前に、お茶でひと息つきましょう。'
  const second = '疲れたときには、無理をせずに休んでください。話したくなったら、いつでも声をかけてくださいね。'

  async function collect(text: string, limits = sentenceChunking) {
    const chunks: TtsInputChunk[] = []
    for await (const chunk of chunkTtsInput(text, { sentenceChunking: limits }))
      chunks.push(chunk)
    return chunks.map(chunk => chunk.text)
  }

  async function collectFromPieces(pieces: string[]) {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const piece of pieces)
          controller.enqueue(new TextEncoder().encode(piece))
        controller.close()
      },
    })
    const chunks: string[] = []
    for await (const chunk of chunkTtsInput(stream.getReader(), { sentenceChunking }))
      chunks.push(chunk.text)
    return chunks
  }

  it('closes a scoped tag at the end of a group and opens it again in the next group', async () => {
    expect(await collect(`<whisper>${first}${second}</whisper>`)).toEqual([
      `<whisper>${first}</whisper>`,
      `<whisper>${second}</whisper>`,
    ])
  })

  it('closes and opens again a scoped tag that has a blank before its closing bracket', async () => {
    expect(await collect(`<whisper >${first}${second}</whisper >`)).toEqual([
      `<whisper >${first}</whisper>`,
      `<whisper>${second}</whisper >`,
    ])
  })

  it('opens nested scoped tags again in the same order', async () => {
    expect(await collect(`<soft><whisper>${first}${second}</whisper></soft>`)).toEqual([
      `<soft><whisper>${first}</whisper></soft>`,
      `<soft><whisper>${second}</whisper></soft>`,
    ])
  })

  it('treats a scoped tag that is never closed as open until the response ends', async () => {
    expect(await collect(`<soft>${first}${second}`)).toEqual([
      `<soft>${first}</soft>`,
      `<soft>${second}</soft>`,
    ])
  })

  it('removes a scoped tag pair that encloses nothing after a split', async () => {
    expect(await collect(`<whisper>${first}</whisper>${second}`)).toEqual([
      `<whisper>${first}</whisper>`,
      second,
    ])
  })

  it('keeps a scoped tag that closes before the split as it is', async () => {
    expect(await collect(`<emphasis>絶対</emphasis>に${first}${second}`)).toEqual([
      `<emphasis>絶対</emphasis>に${first}`,
      second,
    ])
  })

  it('joins text that holds only tags to the group before it', async () => {
    expect(await collect(`${first}${second}[long breathy sigh]`)).toEqual([
      first,
      `${second}[long breathy sigh]`,
    ])
  })

  it('joins a trailing tag that arrives in small pieces', async () => {
    const pieces = [...`${first}${second}[long breathy sigh]`]

    expect(await collectFromPieces(pieces)).toEqual([first, `${second}[long breathy sigh]`])
  })

  it('sends a group on its own when the next text comes too late to join it', async () => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined
    const stream = new ReadableStream<Uint8Array>({
      start(value) { controller = value },
    })
    const iterator = chunkTtsInput(stream.getReader(), { sentenceChunking })
    const next = iterator.next()

    controller!.enqueue(new TextEncoder().encode(`${first}\n`))
    expect((await next).value?.text).toBe(first)
    await new Promise(resolve => setTimeout(resolve, 400))
    controller!.enqueue(new TextEncoder().encode('[long breathy sigh]'))
    controller!.close()

    expect((await iterator.next()).value?.text).toBe('[long breathy sigh]')
    expect((await iterator.next()).done).toBe(true)
  })

  it('does not extend the wait when blanks and tags keep arriving', async () => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined
    const stream = new ReadableStream<Uint8Array>({
      start(value) { controller = value },
    })
    const iterator = chunkTtsInput(stream.getReader(), { sentenceChunking })
    const next = iterator.next()

    const startedAt = performance.now()
    controller!.enqueue(new TextEncoder().encode(`${first}\n`))
    // A blank or a tag arrives every 100 ms for 1.2 seconds, so a wait that restarts never ends in that time.
    const feeding = (async () => {
      for (let index = 0; index < 12; index++) {
        await new Promise(resolve => setTimeout(resolve, 100))
        controller!.enqueue(new TextEncoder().encode(index % 2 === 0 ? ' ' : '[pause]'))
      }
    })()

    const result = await next
    const waited = performance.now() - startedAt
    await feeding
    controller!.close()

    expect(result.value?.text).toBe(first)
    expect(waited).toBeLessThan(700)
  })

  it('joins trailing tags inside an open scoped tag to the group before it', async () => {
    expect(await collect(`<whisper>${first}${second}[soft breathy giggle]</whisper>`)).toEqual([
      `<whisper>${first}</whisper>`,
      `<whisper>${second}[soft breathy giggle]</whisper>`,
    ])
  })

  it('keeps a tag after a group boundary with the group that it leads', async () => {
    expect(await collect(`${first}[cheerful, animated]${second}`)).toEqual([
      first,
      `[cheerful, animated]${second}`,
    ])
  })

  it('does not count tag characters towards the minimum size', async () => {
    const text = '[cheerful, animated, excited]うん。そうだね。<whisper>いいよ</whisper>'

    expect(await collect(text)).toEqual([text])
  })

  it('does not count tag characters towards the maximum size', async () => {
    const tagged = `[cheerful, animated, excited, very happy]${first}`
    const rest = 'またね。'

    expect(await collect(tagged + rest)).toEqual([tagged, rest])
  })

  it('returns a response of only tags as one group', async () => {
    expect(await collect('[long breathy sigh]')).toEqual(['[long breathy sigh]'])
  })

  it('counts a Markdown link as speakable text, not as a tag', async () => {
    const limits = { minChars: 8, maxChars: 50, sentences: 1 }

    expect(await collect('[docs](u)です。次です。', limits)).toEqual(['[docs](u)です。', '次です。'])
  })

  it('keeps each special marker after the group that was open when it arrived', async () => {
    const chunks: TtsInputChunk[] = []
    const input = `${TTS_SPECIAL_TOKEN}<whisper>${first}${TTS_SPECIAL_TOKEN}${second}</whisper>`
    for await (const chunk of chunkTtsInput(input, { sentenceChunking }))
      chunks.push(chunk)

    expect(chunks.map(chunk => [chunk.reason, chunk.text])).toEqual([
      ['hard', `<whisper>${first}</whisper>`],
      ['special', ''],
      ['flush', `<whisper>${second}</whisper>`],
      ['special', ''],
    ])
  })
})

describe('chunk boundaries without sentence grouping', () => {
  it('does not add or move speech tags when the provider does not group sentences', async () => {
    const input = '<whisper>こんにちは。今日は、いい天気ですね。</whisper>[soft breathy giggle]'
    const chunks = await collectChunkText(input)

    expect(chunks.join('')).toBe(input)
    expect(chunks.join('').match(/<\/whisper>/g)).toHaveLength(1)
    expect(chunks.join('').match(/<whisper>/g)).toHaveLength(1)
  })
})
