/** A note or file that cannot be sent however often it is tried: its bytes are not to be had any more. */
export class UnreadableFile extends Error {
  /** What there is of it is not all of it. Otherwise it only could not be read just then. */
  damaged = false
}

const gone = () => new UnreadableFile('The file has changed or is gone. Add it again.')
export const damagedHere = (what: 'voice note' | 'file') => Object.assign(new UnreadableFile(`This ${what} was damaged on this device and can’t be sent.`), { damaged: true })
/** Bytes refused, not a hub or a line: they may be had again from the device. */
export const unread = (e: unknown) => e instanceof UnreadableFile || (e instanceof DOMException && ['NotReadableError', 'NotFoundError'].includes(e.name))

/**
 * Whether storage lost these bytes. An older build could leave one byte, a "?", in a kept file's place
 * (voiceDraft.ts, keepsIdentity): it is read as that byte, or says the length it had and ends early.
 */
export const damaged = async (file: Blob) =>
  file.size > 1 ? !(await file.slice(-1).arrayBuffer()).byteLength : (await file.text()) === '?'

/**
 * Asked before anything leaves, and throws why it cannot. A folder, or a file moved, deleted or written to since
 * it was picked, cannot be read: once on its way, Chromium says only that the request was lost, as for a hub that
 * is away, and WebKit says nothing until the request runs out.
 */
export async function whole(file: Blob, what: 'voice note' | 'file') {
  const cut = await damaged(file).catch((e: unknown) => {
    throw what === 'file' ? gone() : e
  })
  if (cut) throw damagedHere(what)
}

/** A file's bytes on their way out. It could be read when it began (`whole`): one that cannot by now, or gives fewer
 *  than it has, is lost to this page, and what holds it takes it from the device again (draft.ts, keptCopy). */
export async function bytesFrom(file: Blob, from = 0, to = file.size) {
  const bytes = await file.slice(from, to).arrayBuffer().catch(() => { throw gone() })
  if (bytes.byteLength < Math.min(to, file.size) - from) throw damagedHere('file')
  return bytes
}
