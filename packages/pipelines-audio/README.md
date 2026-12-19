# @proj-airi/pipelines-audio

Shared audio-pipeline orchestration for AIRI. The package owns reusable streaming, playback, text-chunking, and transcript-buffering policies without depending on an application UI.

## Use it for

- Building and scheduling speech playback pipelines.
- Parsing streaming-control events.
- Grouping nearby ASR fragments with `createTranscriptBuffer` before a product sends one spoken turn downstream.

## Do not use it for

- Vue or Electron lifecycle state.
- Provider credentials and product-specific error UI.
- Raw audio encoding utilities, which belong in `@proj-airi/audio`.

## Transcript buffering

```ts
import { createTranscriptBuffer } from '@proj-airi/pipelines-audio'

const buffer = createTranscriptBuffer({
  flushDelayMs: 1200,
  flush: async text => sendToChat(text),
})

buffer.push('hello')
buffer.push('world')
await buffer.dispose()
```

## Speech tags

Irodori-TTS v5 reads two kinds of tags in the text. A free-form tag is a short English note in square brackets, for example `[soft breathy giggle]`.
A scoped tag wraps words, for example `<whisper>a secret</whisper>`. Only seven scoped names exist: `soft`, `whisper`, `slow`, `fast`, `forceful`, `emphasis`, and `stress`.

The `speech-tags` module is the one place that defines these tags. Display, text splitting, and response classification all use it.
Use `stripSpeechTags` to hide the tags from text that people read. It keeps Markdown links (including reference links with a definition), checkboxes, and code as they are.

With `sentenceChunking`, tag characters do not count towards `minChars` and `maxChars`. A split never cuts a tag.
A scoped tag that is open at a split closes at the end of that chunk and opens again at the start of the next chunk.
Text that holds only tags, for example a final `[long breathy sigh]`, joins the chunk before it.
A closed chunk waits at most 250 milliseconds for speech, counted from the moment it closed. Blanks and tags that arrive in the meantime do not extend the wait.
If the wait ends first, the chunk goes out alone, and a tag that arrives late becomes its own chunk.
