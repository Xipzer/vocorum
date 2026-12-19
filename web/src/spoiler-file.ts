// A file sent as a spoiler, however it was marked: Discord's SPOILER_ name, its attachment flag, or
// the hub's own `spoiler`. The one test for the chat's covered file (Media.tsx) and for every line
// that would name the file: such a line says Spoiler (src/spoiler-text.ts), never the file's name.
import type { Attachment } from './api.ts'
import { SPOILER_WORD } from '../../src/spoiler-text.ts'

const IS_SPOILER = 1 << 3
export const isSpoiler = (a: Pick<Attachment, 'filename' | 'flags' | 'spoiler'>) => a.filename.startsWith('SPOILER_') || ((a.flags ?? 0) & IS_SPOILER) !== 0 || Boolean(a.spoiler)

/** A file's name where one line stands for it. */
export const shownFileName = (a: Pick<Attachment, 'filename' | 'flags' | 'spoiler'>) => (isSpoiler(a) ? SPOILER_WORD : a.filename)
