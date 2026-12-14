import { describe, expect, it } from 'vitest'

import {
  findIncompleteSpeechTagStart,
  findSpeechTags,
  findSpeechTagSafeEnd,
  hideScopedSpeechTags,
  isScopedSpeechTagMarkup,
  openScopedSpeechTags,
  removeEmptyScopedSpeechTags,
  removeSpeechTags,
  revealScopedSpeechTags,
  SCOPED_SPEECH_TAG_NAMES,
  stripSpeechTags,
} from './speech-tags'

describe('speech tag definition', () => {
  it('lists the seven scoped tags of Irodori-TTS v5', () => {
    expect(SCOPED_SPEECH_TAG_NAMES).toEqual(['soft', 'whisper', 'slow', 'fast', 'forceful', 'emphasis', 'stress'])
  })

  it('finds free-form tags and scoped tags in order', () => {
    const text = '[cheerful, animated]こんにちは<whisper>ひみつ</whisper>[soft breathy giggle]'

    expect(findSpeechTags(text)).toEqual([
      { kind: 'free-form', start: 0, end: 20 },
      { kind: 'scoped', name: 'whisper', closing: false, start: 25, end: 34 },
      { kind: 'scoped', name: 'whisper', closing: true, start: 37, end: 47 },
      { kind: 'free-form', start: 47, end: 68 },
    ])
  })

  it('matches scoped tag names without regard to letter case', () => {
    expect(findSpeechTags('<Whisper>a</WHISPER>')).toMatchObject([
      { kind: 'scoped', name: 'whisper', closing: false },
      { kind: 'scoped', name: 'whisper', closing: true },
    ])
    expect(isScopedSpeechTagMarkup('<Emphasis>')).toBe(true)
    expect(isScopedSpeechTagMarkup('</Soft>')).toBe(true)
  })

  it('does not take other angle brackets for scoped tags', () => {
    expect(findSpeechTags('<think>x</think> <b>y</b> 1 < 2 and 3 > 2 <whisper attr>z')).toEqual([])
    expect(isScopedSpeechTagMarkup('<think>')).toBe(false)
    expect(isScopedSpeechTagMarkup('<whisper attr>')).toBe(false)
  })

  it.each([
    ['a Markdown link', '[docs](https://example.com)'],
    ['an empty checkbox', '- [ ] buy milk'],
    ['a checked checkbox', '- [x] buy milk'],
    ['a capital checked checkbox', '- [X] buy milk'],
    ['Japanese brackets', '[ここだけの話]'],
    ['a number', '[1]'],
    ['a description with punctuation', '[sigh...]'],
    ['a description with digits', '[take 2]'],
    ['a description that is too long', `[${'a'.repeat(65)}]`],
  ])('does not take %s for a free-form tag', (_name, text) => {
    expect(findSpeechTags(text)).toEqual([])
    expect(stripSpeechTags(text)).toBe(text)
  })

  it('takes a scoped tag with blanks before its closing bracket for a scoped tag', () => {
    expect(findSpeechTags('<whisper >secret</whisper >')).toEqual([
      { kind: 'scoped', name: 'whisper', closing: false, start: 0, end: 10 },
      { kind: 'scoped', name: 'whisper', closing: true, start: 16, end: 27 },
    ])
    expect(isScopedSpeechTagMarkup('<Soft\n>')).toBe(true)
    expect(openScopedSpeechTags('<whisper >secret')).toEqual(['whisper'])
    expect(removeEmptyScopedSpeechTags('a<whisper > </whisper >b')).toBe('ab')
    expect(stripSpeechTags('<whisper >secret</whisper >')).toBe('secret')
    expect(removeSpeechTags('<whisper >secret</whisper >')).toBe('secret')
  })

  it('takes a description with a hyphen, a comma, and an apostrophe for a free-form tag', () => {
    expect(findSpeechTags('[drawn-out, can\'t believe it]')).toHaveLength(1)
  })
})

describe('stripSpeechTags', () => {
  it('removes scoped tags and keeps the words inside them', () => {
    expect(stripSpeechTags('<whisper>ここだけの話</whisper>だよ')).toBe('ここだけの話だよ')
    expect(stripSpeechTags('<soft><slow>おやすみ</slow></soft>')).toBe('おやすみ')
  })

  it('does not leave a space at the start of a line', () => {
    expect(stripSpeechTags('[cheerful] こんにちは')).toBe('こんにちは')
    expect(stripSpeechTags('[cheerful][pause] こんにちは')).toBe('こんにちは')
    expect(stripSpeechTags('一行目\n[shy, breathy] 二行目')).toBe('一行目\n二行目')
  })

  it('keeps the indentation of a line, because Markdown reads it', () => {
    expect(stripSpeechTags('  - [cheerful] item')).toBe('  - item')
    expect(stripSpeechTags('  [cheerful] item')).toBe('  item')
  })

  it('does not double a space where a tag stood between spaces', () => {
    expect(stripSpeechTags('well [pause] then')).toBe('well then')
    expect(stripSpeechTags('well[pause] then')).toBe('well then')
    expect(stripSpeechTags('well [pause]then')).toBe('well then')
    expect(stripSpeechTags('well[pause]then')).toBe('wellthen')
  })

  it('does not leave a space at the end of a line', () => {
    expect(stripSpeechTags('ありがとう [soft breathy sigh]')).toBe('ありがとう')
    expect(stripSpeechTags('ありがとう [soft breathy sigh]\n次の行')).toBe('ありがとう\n次の行')
  })

  it('removes a line that held only tags together with its line break', () => {
    expect(stripSpeechTags('一行目\n[long breathy sigh]\n二行目')).toBe('一行目\n二行目')
    expect(stripSpeechTags('一行目\n[long breathy sigh]')).toBe('一行目')
    expect(stripSpeechTags('[pause]\n一行目')).toBe('一行目')
  })

  it('keeps links, checkboxes, and Japanese brackets while it removes the tags next to them', () => {
    const text = '[cheerful] see [the docs](https://example.com) and [ここ] [pause]\n- [x] done [soft breathy giggle]'

    expect(stripSpeechTags(text)).toBe('see [the docs](https://example.com) and [ここ]\n- [x] done')
  })

  it('keeps brackets and tags inside Markdown code', () => {
    const text = 'use `items[index]` and `<whisper>` [pause] here\n```ts\nconst a = list[i] // [soft] <fast>\n```\n[cheerful] done'

    expect(stripSpeechTags(text)).toBe('use `items[index]` and `<whisper>` here\n```ts\nconst a = list[i] // [soft] <fast>\n```\ndone')
  })

  it('keeps everything after a code fence that is still open', () => {
    expect(stripSpeechTags('[cheerful] go\n```ts\nlist[i] [pause]')).toBe('go\n```ts\nlist[i] [pause]')
  })

  it('does not join the words around a tag that stands next to inline code', () => {
    expect(stripSpeechTags('text [pause] `code` more')).toBe('text `code` more')
    expect(stripSpeechTags('`code` [pause] text')).toBe('`code` text')
  })

  it('does not leave a space in front of a mark where a tag stood', () => {
    expect(stripSpeechTags('Hello [pause]. Next')).toBe('Hello. Next')
    expect(stripSpeechTags('Hello [pause] , next')).toBe('Hello, next')
    expect(stripSpeechTags('Hello[pause] ! Next')).toBe('Hello! Next')
    expect(stripSpeechTags('そうだね <whisper>ひみつ</whisper>。次')).toBe('そうだね ひみつ。次')
    expect(stripSpeechTags('そうだね [soft breathy sigh]、次')).toBe('そうだね、次')
    expect(stripSpeechTags('well [pause] then')).toBe('well then')
  })

  it('keeps a space in front of a mark when no tag stood there', () => {
    expect(stripSpeechTags('Hello . [pause] next')).toBe('Hello . next')
  })

  it('keeps Markdown reference links and their definitions', () => {
    const text = 'See [the docs][docs] and [docs] [pause] or [docs][].\n\n[docs]: https://example.com\n[next]: https://example.org/next'

    expect(stripSpeechTags(text)).toBe('See [the docs][docs] and [docs] or [docs][].\n\n[docs]: https://example.com\n[next]: https://example.org/next')
  })

  it('keeps the text of a reference link that stands before a defined label', () => {
    expect(stripSpeechTags('read [guide][ref] now\n[ref]: https://example.com')).toBe('read [guide][ref] now\n[ref]: https://example.com')
  })

  it('removes consecutive tags when the text defines no reference', () => {
    expect(stripSpeechTags('[cheerful][pause] hello [soft][pause] there')).toBe('hello there')
  })

  it('returns text without tags as it is', () => {
    const text = '  plain  text with  spaces \n\n and lines  '

    expect(stripSpeechTags(text)).toBe(text)
  })

  it('keeps private-use characters in the text, also next to real code spans', () => {
    expect(stripSpeechTags('0 [laugh] keep')).toBe('0 keep')
    expect(stripSpeechTags('0 `code` [laugh] 1 keep')).toBe('0 `code` 1 keep')
  })

  it('keeps every code span in its place when the text has many of them', () => {
    expect(stripSpeechTags('`a` [pause] `b` [pause] `c`\n[pause]\n```x[i]```')).toBe('`a` `b` `c`\n```x[i]```')
  })

  it('strips a long text in time that grows in a straight line', () => {
    const count = 20_000
    const text = Array.from({ length: count }).fill('word [pause]').join(' ')

    const startedAt = performance.now()
    const stripped = stripSpeechTags(text)
    const elapsed = performance.now() - startedAt

    expect(stripped).toBe(Array.from({ length: count }).fill('word').join(' '))
    // Reading the whole output at each tag made this text take seconds.
    expect(elapsed).toBeLessThan(1500)
  })
})

describe('removeSpeechTags', () => {
  it('removes tags and keeps every other character', () => {
    expect(removeSpeechTags('[pause] a <whisper>b</whisper> c')).toBe(' a b c')
  })
})

describe('openScopedSpeechTags', () => {
  it('returns the open tags with the outermost first', () => {
    expect(openScopedSpeechTags('<soft>a<whisper>b')).toEqual(['soft', 'whisper'])
  })

  it('drops a tag when its closing tag arrives', () => {
    expect(openScopedSpeechTags('<soft>a<whisper>b</whisper>c')).toEqual(['soft'])
  })

  it('closes a tag that was left open inside the closed one', () => {
    expect(openScopedSpeechTags('<soft>a<whisper>b</soft>c')).toEqual([])
  })

  it('ignores a closing tag without an opening tag', () => {
    expect(openScopedSpeechTags('a</whisper>b<soft>')).toEqual(['soft'])
  })

  it('closes the innermost tag of a repeated name', () => {
    expect(openScopedSpeechTags('<soft><soft>a</soft>')).toEqual(['soft'])
  })
})

describe('removeEmptyScopedSpeechTags', () => {
  it('removes empty pairs, including pairs that nest', () => {
    expect(removeEmptyScopedSpeechTags('<soft><whisper> </whisper></soft>こんにちは<slow></slow>')).toBe('こんにちは')
  })

  it('keeps a pair that encloses a free-form tag', () => {
    expect(removeEmptyScopedSpeechTags('<whisper>[pause]</whisper>')).toBe('<whisper>[pause]</whisper>')
  })
})

describe('findIncompleteSpeechTagStart', () => {
  it.each([
    ['a partial scoped tag name', 'Hello <whi', 6],
    ['an opening bracket', 'Hello <', 6],
    ['the start of a closing tag', 'Hello </', 6],
    ['a partial closing tag', 'Hello </whisp', 6],
    ['a partial free-form tag', 'Hello [soft bre', 6],
    ['a lone square bracket', 'Hello [', 6],
  ])('finds %s', (_name, text, start) => {
    expect(findIncompleteSpeechTagStart(text)).toBe(start)
  })

  it.each([
    ['text without a tag', 'Hello world'],
    ['a complete scoped tag', 'Hello <whisper>'],
    ['a complete free-form tag', 'Hello [pause]'],
    ['a name that is no scoped tag prefix', 'Hello <thi'],
    ['a control marker start', 'Hello <|'],
    ['a bracket with a digit', 'Hello [take 2'],
    ['a bracket with punctuation', 'Hello [note:'],
  ])('does not find %s', (_name, text) => {
    expect(findIncompleteSpeechTagStart(text)).toBe(text.length)
  })
})

describe('findSpeechTagSafeEnd', () => {
  it('returns the limit when no tag is cut', () => {
    expect(findSpeechTagSafeEnd('Hello world', 5)).toBe(5)
  })

  it('moves the cut before a complete tag that it cuts', () => {
    expect(findSpeechTagSafeEnd('Hello </whisper> bye', 12)).toBe(6)
    expect(findSpeechTagSafeEnd('Hello [soft breathy giggle] bye', 20)).toBe(6)
  })

  it('keeps a cut that falls on the edge of a tag', () => {
    expect(findSpeechTagSafeEnd('Hello [pause] bye', 6)).toBe(6)
    expect(findSpeechTagSafeEnd('Hello [pause] bye', 13)).toBe(13)
  })

  it('stops before an unfinished tag at the end', () => {
    expect(findSpeechTagSafeEnd('Hello <whi', 10)).toBe(6)
    expect(findSpeechTagSafeEnd('Hello [soft bre', 100)).toBe(6)
  })
})

describe('hideScopedSpeechTags', () => {
  it.each([
    ['blanks before the closing bracket', '<whisper >secret</whisper >'],
  ])('hides a tag with %s so that no element is left for an HTML parser', (_name, text) => {
    const hidden = hideScopedSpeechTags(text)

    expect(hidden).toHaveLength(text.length)
    expect(hidden).not.toContain('<')
    expect(revealScopedSpeechTags(hidden)).toBe(text)
  })

  it('does not hide a name that only starts with a scoped tag name', () => {
    expect(hideScopedSpeechTags('<slowly>x</slowly>')).toBe('<slowly>x</slowly>')
  })

  it('keeps the length and hides only complete scoped tags', () => {
    const text = '<think>a</think><Whisper>b</Whisper>[pause]<whi'
    const hidden = hideScopedSpeechTags(text)

    expect(hidden).toHaveLength(text.length)
    expect(hidden.startsWith('<think>a</think>')).toBe(true)
    expect(hidden).not.toContain('<Whisper>')
    expect(hidden).not.toContain('</Whisper>')
    expect(hidden.endsWith('[pause]<whi')).toBe(true)
  })

  it('gives back the original text when it is revealed', () => {
    const text = '<think>a</think><Whisper>b</Whisper>[pause]<whi'

    expect(revealScopedSpeechTags(hideScopedSpeechTags(text))).toBe(text)
  })
})
