import { describe, expect, it } from 'vitest'

import { useLlmmarkerParser } from './llm-marker-parser'

/**
 * @example
 * const parser = useLlmmarkerParser({ onLiteral, onSpecial })
 */
describe('useLlmmarkerParser', () => {
  /**
   * @example
   * Plain model text is emitted as literal output.
   */
  it('parses pure literals', async () => {
    const collectedLiterals: string[] = []
    const parser = useLlmmarkerParser({
      onLiteral: (literal) => {
        collectedLiterals.push(literal)
      },
    })

    await parser.consume('Hello, world!')
    await parser.end()

    expect(collectedLiterals.join('')).toBe('Hello, world!')
  })

  /**
   * @example
   * `<|...|>` markers are emitted as special output.
   */
  it('parses special markers separately from literals', async () => {
    const collectedLiterals: string[] = []
    const collectedSpecials: string[] = []
    const parser = useLlmmarkerParser({
      onLiteral: (literal) => {
        collectedLiterals.push(literal)
      },
      onSpecial: (special) => {
        collectedSpecials.push(special)
      },
    })

    await parser.consume('Hello <|ACT|> world')
    await parser.end()

    expect(collectedLiterals.join('')).toBe('Hello  world')
    expect(collectedSpecials).toEqual(['<|ACT|>'])
  })

  /**
   * @example
   * Unfinished markers are withheld instead of leaking into literal text.
   */
  it('does not include unfinished special markers', async () => {
    const collectedLiterals: string[] = []
    const collectedSpecials: string[] = []
    const parser = useLlmmarkerParser({
      onLiteral: (literal) => {
        collectedLiterals.push(literal)
      },
      onSpecial: (special) => {
        collectedSpecials.push(special)
      },
    })

    await parser.consume('<|unfinished')
    await parser.end()

    expect(collectedLiterals).toEqual([])
    expect(collectedSpecials).toEqual([])
  })

  /**
   * @example
   * A speech tag that arrives in pieces is emitted whole.
   */
  describe('speech tags', () => {
    async function parse(chunks: string[]) {
      const emitted: string[] = []
      const parser = useLlmmarkerParser({
        onLiteral: (literal) => {
          emitted.push(literal)
        },
      })
      for (const chunk of chunks)
        await parser.consume(chunk)
      await parser.end()
      return emitted
    }

    function expectNoSplitTag(emitted: string[]) {
      for (const literal of emitted) {
        expect(literal.match(/</g) ?? []).toHaveLength((literal.match(/>/g) ?? []).length)
        expect(literal.match(/\[/g) ?? []).toHaveLength((literal.match(/\]/g) ?? []).length)
      }
    }

    it('does not emit half of a scoped tag', async () => {
      const emitted = await parse(['Hello <whi', 'sper>secret</whis', 'per> bye'])

      expect(emitted.join('')).toBe('Hello <whisper>secret</whisper> bye')
      expectNoSplitTag(emitted)
    })

    it('does not emit half of a free-form tag', async () => {
      const emitted = await parse(['Hello [soft bre', 'athy giggle] bye'])

      expect(emitted.join('')).toBe('Hello [soft breathy giggle] bye')
      expectNoSplitTag(emitted)
    })

    it('emits each tag whole when the text arrives one character at a time', async () => {
      const text = 'a <whisper>b</whisper> [laugh] c'
      const emitted = await parse([...text])

      expect(emitted.join('')).toBe(text)
      expectNoSplitTag(emitted)
    })

    it('emits text that only looks like the start of a tag when the stream ends', async () => {
      const emitted = await parse(['Hello <whi'])

      expect(emitted.join('')).toBe('Hello <whi')
    })

    it('emits text that cannot become a tag without waiting', async () => {
      const emitted = await parse(['Hello <b', ' and more text here'])

      expect(emitted.join('')).toBe('Hello <b and more text here')
    })

    it('keeps special markers next to speech tags', async () => {
      const literals: string[] = []
      const specials: string[] = []
      const parser = useLlmmarkerParser({
        onLiteral: (literal) => {
          literals.push(literal)
        },
        onSpecial: (special) => {
          specials.push(special)
        },
      })
      for (const chunk of ['[cheerful] <|ACT:{"emotion":"happy"}|> Hi <whi', 'sper>x</whisper>'])
        await parser.consume(chunk)
      await parser.end()

      expect(specials).toEqual(['<|ACT:{"emotion":"happy"}|>'])
      expect(literals.join('')).toBe('[cheerful]  Hi <whisper>x</whisper>')
    })
  })
})
