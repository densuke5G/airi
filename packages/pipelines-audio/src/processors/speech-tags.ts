/**
 * Tags that direct the delivery of speech in Irodori-TTS v5.
 *
 * A free-form tag is a short English description in square brackets, such as `[soft breathy giggle]`.
 * It has no closing tag. A scoped tag encloses text as `<whisper>words</whisper>`, and only seven names exist.
 *
 * This module is the single definition of both syntaxes. The response categoriser, the TTS chunker,
 * and the chat display all use it, so they agree on what a tag is.
 */

/** The only scoped tag names that Irodori-TTS v5 knows. Any other `<name>` is plain text to it. */
export const SCOPED_SPEECH_TAG_NAMES = ['soft', 'whisper', 'slow', 'fast', 'forceful', 'emphasis', 'stress'] as const

export type ScopedSpeechTagName = (typeof SCOPED_SPEECH_TAG_NAMES)[number]

export type SpeechTag
  = | { kind: 'free-form', start: number, end: number }
    | { kind: 'scoped', name: ScopedSpeechTagName, closing: boolean, start: number, end: number }

const scopedNames = SCOPED_SPEECH_TAG_NAMES.join('|')
// A scoped tag can have blanks between its name and `>`, such as `<whisper >`. HTML reads that form as a tag too.
const scopedTagExactPattern = new RegExp(String.raw`^<\/?(?:${scopedNames})\s*>$`, 'i')
const emptyScopePattern = new RegExp(String.raw`<(${scopedNames})\s*>\s*<\/\1\s*>`, 'gi')
const scopedTagPattern = new RegExp(String.raw`<\/?(?:${scopedNames})\s*>`, 'gi')
// A free-form tag starts with an English letter. It holds only letters, spaces, commas, hyphens, and apostrophes.
// Markdown links, checkboxes, digits, and other scripts do not match. A length limit stops a stray `[` from waiting forever.
const freeFormTagSource = String.raw`\[(?!x\])[a-z][a-z ,'’-]{0,63}\](?!\()`
const speechTagPattern = new RegExp(String.raw`<(\/?)(${scopedNames})\s*>|${freeFormTagSource}`, 'gi')
// The longest tail of a text that can still become a tag: `[` with a partial description, or `<` with a partial name.
const incompleteTagPattern = /\[(?:[a-z][a-z ,'’-]{0,63})?$|<\/?(?:[a-z]+\s*)?$/i

// NOTICE:
// The categoriser parses model text as HTML, and a scoped tag looks like an unknown element.
// A private-use character in place of `<` hides the tag but keeps its length.
// Source: packages/core-agent/src/runtime/response-categoriser.ts.
// Remove when the categoriser stops using an HTML parser.
const SCOPED_TAG_MASK = '\uE000'

// A blank before one of these marks reads badly, so it goes when a tag in front of the mark is removed.
const closingPunctuationPattern = /^[.,!?;:)。、，．！？；：…）」』】]/
// A Markdown reference definition is a line such as `[docs]: https://example.com`.
const referenceDefinitionPattern = /^[ \t]{0,3}\[([^\]\n]+)\]:[ \t]*\S/gm
const referenceLabelPattern = /^\[([^\]\n]*)\]/

// Markdown code is shown as it is. A bracket in code, such as `items[index]`, is not a speech tag.
const codeSpanPattern = /```[\s\S]*?(?:```|$)|`[^`\n]+`/g
// A code span is hidden from the tag search by a run of this character. The run has the length of the span,
// and the output is built from the original text. So a text that already holds this character stays as it is.
const CODE_SPAN_MASK = '\uE001'

/**
 * Finds every complete tag in text, in order.
 *
 * @example
 * findSpeechTags('[cheerful]<whisper>hi')
 * // => [{ kind: 'free-form', start: 0, end: 10 }, { kind: 'scoped', name: 'whisper', closing: false, start: 10, end: 19 }]
 */
export function findSpeechTags(text: string): SpeechTag[] {
  const tags: SpeechTag[] = []
  for (const match of text.matchAll(speechTagPattern)) {
    const start = match.index
    const end = start + match[0].length
    tags.push(match[2] === undefined
      ? { kind: 'free-form', start, end }
      : { kind: 'scoped', name: match[2].toLowerCase() as ScopedSpeechTagName, closing: match[1] === '/', start, end })
  }
  return tags
}

/** Returns true when the text is exactly one opening or closing scoped tag, such as `<whisper>` or `</Whisper>`. */
export function isScopedSpeechTagMarkup(text: string): boolean {
  return scopedTagExactPattern.test(text)
}

/**
 * Removes tags and keeps all other characters, including the spaces around a tag.
 * Use it to measure the spoken text. Use {@link stripSpeechTags} for text that people read.
 */
export function removeSpeechTags(text: string): string {
  return text.replace(speechTagPattern, '')
}

/**
 * Removes tags from text that people read, and repairs the spaces that the tags leave behind.
 *
 * A tag that starts a line does not leave a space at the line start. A tag at a line end does not leave a
 * trailing space. A tag between two spaces leaves one space. A space before `.`, `,`, `!`, `?`, `。`, or `、`
 * goes away when a tag stood in front of it. A line that held only tags disappears.
 * Markdown code stays as it is. Markdown reference links stay as they are too. These are `[text][ref]`,
 * `[ref]`, and the line `[ref]: https://example.com`, when the text has a definition for `ref`.
 *
 * @example
 * stripSpeechTags('[cheerful] こんにちは [pause] <whisper>ひみつ</whisper>')
 * // => 'こんにちは ひみつ'
 */
export function stripSpeechTags(text: string): string {
  if (!text.includes('[') && !text.includes('<'))
    return text

  return stripTagsFromProse(text, text.replace(codeSpanPattern, span => CODE_SPAN_MASK.repeat(span.length)))
}

function normalizeReferenceLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase()
}

function isHorizontalSpace(char: string | undefined): boolean {
  return char === ' ' || char === '\t'
}

/**
 * Removes the tags of `text` from `source`.
 *
 * `text` is `source` with every Markdown code span masked. It has the same length, so the offsets match.
 * The search and the space checks read `text`, and the output is built from `source`.
 *
 * The cost grows in a straight line with the length of the text. The output is kept as a list of pieces,
 * together with the shape of its end, so that no step reads the whole output again.
 */
function stripTagsFromProse(source: string, text: string): string {
  const horizontalSpace = /[ \t]*/y
  const referenceLabels = new Set([...text.matchAll(referenceDefinitionPattern)].map(match => normalizeReferenceLabel(match[1])))
  const isReferenceLabel = (label: string) => referenceLabels.has(normalizeReferenceLabel(label))
  let pieces: string[] = []
  // The shape of the output end. `indentation` counts the spaces and tabs at the end.
  // `atLineStart` tells that the output before that indentation is empty or ends with a line break.
  let indentation = 0
  let atLineStart = true
  let cursor = 0

  function append(piece: string) {
    if (piece === '')
      return

    pieces.push(piece)
    let trailing = 0
    while (trailing < piece.length && isHorizontalSpace(piece[piece.length - 1 - trailing]))
      trailing++

    if (trailing === piece.length) {
      indentation += trailing
      return
    }
    indentation = trailing
    atLineStart = piece[piece.length - 1 - trailing] === '\n'
  }

  function trimIndentation() {
    let remaining = indentation
    while (remaining > 0) {
      const last = pieces[pieces.length - 1]
      if (last.length <= remaining) {
        remaining -= last.length
        pieces.pop()
      }
      else {
        pieces[pieces.length - 1] = last.slice(0, last.length - remaining)
        remaining = 0
      }
    }
    indentation = 0
  }

  // Only the last tag of the text can leave the output end at the text end, so this runs at most once.
  function dropTrailingLineBreak() {
    const output = pieces.join('')
    if (!output.endsWith('\n'))
      return

    pieces = []
    indentation = 0
    atLineStart = true
    append(output.slice(0, -1))
  }

  for (const match of text.matchAll(speechTagPattern)) {
    if (referenceLabels.size > 0 && match[0].startsWith('[')) {
      // A label that the text defines is a Markdown link. A bracket right before such a label is its link text.
      const nextLabel = referenceLabelPattern.exec(text.slice(match.index + match[0].length))
      if (isReferenceLabel(match[0].slice(1, -1)) || (nextLabel && isReferenceLabel(nextLabel[1])))
        continue
    }

    append(source.slice(cursor, match.index))
    cursor = match.index + match[0].length

    horizontalSpace.lastIndex = cursor
    const following = horizontalSpace.exec(text)![0].length
    const afterSpace = cursor + following
    let lineBreak = ''
    if (text.startsWith('\r\n', afterSpace))
      lineBreak = '\r\n'
    else if (text[afterSpace] === '\n')
      lineBreak = '\n'
    const atLineEnd = lineBreak !== '' || afterSpace === text.length

    if (atLineStart && atLineEnd) {
      // The line held only tags. Remove it with its line break.
      trimIndentation()
      cursor = afterSpace + lineBreak.length
      if (lineBreak === '')
        dropTrailingLineBreak()
    }
    else if (atLineStart) {
      // Keep the indentation, because Markdown reads it.
      cursor = afterSpace
    }
    else if (atLineEnd) {
      trimIndentation()
      cursor = afterSpace
    }
    else if (closingPunctuationPattern.test(text.slice(afterSpace, afterSpace + 1))) {
      // A mark follows the tag. Do not leave a space in front of the mark.
      trimIndentation()
      cursor = afterSpace
    }
    else if (indentation > 0) {
      // A space already stands before the tag. Drop the space after it.
      cursor = afterSpace
    }
  }

  append(source.slice(cursor))
  return pieces.join('')
}

/**
 * Returns the scoped tags that are still open at the end of text, outermost first.
 *
 * A closing tag closes the innermost open tag of its name, and any tag left open inside it.
 * A closing tag without an opening tag has no effect.
 *
 * @example
 * openScopedSpeechTags('<soft>a<whisper>b</whisper>c')
 * // => ['soft']
 */
export function openScopedSpeechTags(text: string): ScopedSpeechTagName[] {
  const open: ScopedSpeechTagName[] = []
  for (const tag of findSpeechTags(text)) {
    if (tag.kind !== 'scoped')
      continue
    if (!tag.closing) {
      open.push(tag.name)
      continue
    }
    const index = open.lastIndexOf(tag.name)
    if (index >= 0)
      open.length = index
  }
  return open
}

/** Removes scoped tag pairs that enclose nothing, such as `<whisper> </whisper>`, including pairs that nest. */
export function removeEmptyScopedSpeechTags(text: string): string {
  let current = text
  let next = current.replace(emptyScopePattern, '')
  while (next !== current) {
    current = next
    next = current.replace(emptyScopePattern, '')
  }
  return current
}

/**
 * Returns the index where an unfinished tag starts at the end of text, or the text length when there is none.
 *
 * Use it to hold back the end of a stream until the next chunk shows whether the tag is real.
 * Text such as `<whi`, `</`, or `[soft bre` can still become a tag.
 *
 * @example
 * findIncompleteSpeechTagStart('Hello <whi')
 * // => 6
 */
export function findIncompleteSpeechTagStart(text: string): number {
  const match = incompleteTagPattern.exec(text)
  if (!match)
    return text.length

  if (match[0].startsWith('<')) {
    const name = match[0].replace(/^<\/?/, '').trim().toLowerCase()
    if (!SCOPED_SPEECH_TAG_NAMES.some(candidate => candidate.startsWith(name)))
      return text.length
  }
  return match.index
}

/**
 * Returns the largest index at or below `limit` where a stream can be cut without splitting a tag.
 *
 * The cut is never inside a complete tag, and never inside an unfinished tag at the end of text.
 * Use it to decide how much of a growing buffer is safe to hand on.
 *
 * @example
 * findSpeechTagSafeEnd('Hello </whisper> bye', 12)
 * // => 6
 */
export function findSpeechTagSafeEnd(text: string, limit: number): number {
  const end = Math.min(limit, findIncompleteSpeechTagStart(text))
  const enclosing = findSpeechTags(text).find(tag => tag.start < end && end < tag.end)
  return enclosing ? enclosing.start : end
}

/**
 * Replaces the `<` of each complete scoped tag with a private-use character.
 * Every form that {@link findSpeechTags} reads as a scoped tag is hidden, such as `<whisper >` too.
 * A tag that stays an element swallows the text after it when its closing tag is hidden.
 * The result has the same length as the input, so offsets in it match offsets in the input.
 */
export function hideScopedSpeechTags(text: string): string {
  return text.replace(scopedTagPattern, tag => SCOPED_TAG_MASK + tag.slice(1))
}

/** Restores the `<` that {@link hideScopedSpeechTags} replaced. */
export function revealScopedSpeechTags(text: string): string {
  return text.replaceAll(SCOPED_TAG_MASK, '<')
}
