// The one test for the chat's covered file (Media.tsx) and for every line that would name the file: such a line
// says Spoiler (src/spoiler-text.ts), never the file's name. A list takes its files from `listedFiles`, which also
// knows the ones only their component covers.
import type { Attachment } from './api.ts'
import { spoilerFile } from '../../src/spoiler-files.ts'
import { SPOILER_WORD } from '../../src/spoiler-text.ts'

export { listedFiles } from '../../src/spoiler-files.ts'
export const isSpoiler: (a: Pick<Attachment, 'filename' | 'flags' | 'spoiler'>) => boolean = spoilerFile

/** A file's name where one line stands for it. */
export const shownFileName = (a: Pick<Attachment, 'filename' | 'flags' | 'spoiler'>) => (isSpoiler(a) ? SPOILER_WORD : a.filename)
