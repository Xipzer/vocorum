// What a message with no words of its own carries, for a line that has room for words alone: an alert, the notice in the app, a
// row of the Messages list, a reply. One rule, so the same picture is not a file in one place and an image in the next.
import { mediaKind } from './media-type.ts'
import { listedFiles, spoilerFile, type FileMark } from './spoiler-files.ts'
import { SPOILER_WORD } from './spoiler-text.ts'
import { voiceClock } from './waveform.ts'

const VOICE = 1 << 13
type Carried = FileMark & { content_type?: string; duration_secs?: number }

/** '' where it carries no file. `secs`: how long its voice note is, where that is known better than its file says. */
export function fileWords({ attachments, components, flags }: { attachments?: Carried[] | null; components?: unknown; flags?: number }, secs?: number): string {
  if ((flags ?? 0) & VOICE) {
    // The note's player's own clock, so the two never differ.
    const long = secs ?? attachments?.[0]?.duration_secs ?? 0
    return long > 0 ? `Voice message, ${voiceClock(long)}` : 'Voice message'
  }
  const files = listedFiles({ attachments, components }), first = files[0]
  if (!first) return ''
  // A spoilered file is named Spoiler: neither its name nor what kind it is shows before a tap.
  const type = mediaKind(first), kind = spoilerFile(first) ? SPOILER_WORD : type === 'image' ? 'Image' : type === 'video' ? 'Video' : type === 'audio' ? 'Audio' : first.filename || 'File'
  return files.length > 1 ? `${kind} and ${files.length - 1} more` : kind
}
