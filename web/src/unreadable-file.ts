/** A note or file that cannot be sent however often it is tried: its bytes are not to be had any more. */
export class UnreadableFile extends Error {}

export const damagedHere = (what: 'voice note' | 'file') => new UnreadableFile(`This ${what} was damaged on this device and can’t be sent.`)

/**
 * Whether storage lost these bytes. An older build could leave one byte, a "?", in a kept file's place
 * (voiceDraft.ts, keepsIdentity): it is read as that byte, or says the length it had and ends early.
 */
export const damaged = async (file: Blob) => {
  try {
    return file.size > 1 ? !(await file.slice(-1).arrayBuffer()).byteLength : (await file.text()) === '?'
  } catch { return false }
}
