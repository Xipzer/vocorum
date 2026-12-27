// A line a host adds under a person's message for its bot alone: "-# from 2030-01-01 05:27 UTC, before ...".
//
// The bot (Kimaki) names the thread after the first words of what it gets, but leaves out a last line that begins
// like this one (its session-links.ts, withoutSource). It also reads the message for more than words:
//   "words. queue", ". btw", ". fork"   only at the very end, so such a word stays behind the line
//   "!command", "/command words"        all of it is run, so nothing is added
//   a voice message                     what is heard is put behind the text, so a line would stand in front of it
import type { APIMessage } from 'discord-api-types/v10'

const LAST_WORD = /(?:btw(?:\s+(?:queue|q))?|fork|queue|q)\.?$/i
const LAST_WORD_MAX = 20
const COMMAND = /^(?:!|\/[\w.:-]+(?:\s|$))/
const AUDIO_NAME = /\.(?:m4a|mp3|oga|ogg|opus|wav)$/i

const isVoice = (file: APIMessage['attachments'][number]) => Boolean(file.waveform) || Boolean(file.content_type?.startsWith('audio/')) || AUDIO_NAME.test(file.filename)

export function noteUnder({ content, attachments }: Pick<APIMessage, 'content' | 'attachments'>, from: string): string {
  const text = content.trim(), line = `-# from ${from}`
  if (COMMAND.test(text) || attachments.some(isVoice)) return content
  // The line alone would be taken for the words.
  if (!text) return attachments.length ? `${attachments.length === 1 ? 'A file' : `${attachments.length} files`}\n\n${line}` : content
  const last = LAST_WORD.exec(text.slice(-LAST_WORD_MAX))?.[0]
  if (last) {
    const before = text.slice(0, -last.length), words = before.trimEnd()
    if (words && (/[.!?,;:]$/.test(words) || before.slice(words.length).includes('\n'))) return `${words}\n\n${line}\n${last}`
  }
  return `${text}\n\n${line}`
}
