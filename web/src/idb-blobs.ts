// Every Blob this app keeps in IndexedDB goes through here (voice drafts, their encoder fragments, attached and
// staged files, the chat wallpaper). Some WebKit storage refuses a Blob or File value: Safari's Private Browsing,
// and a WebKit window with no profile on disk ("Error preparing Blob/File data to be stored in object store"). It
// keeps the bytes. Once it has refused one, this window keeps each Blob as its bytes and its type, and every reader
// gets a Blob back. Only that refusal switches: a quota or access error is never turned into anything else.

export type Packed = { bytes: ArrayBuffer; type: string }
const packs = new WeakMap<Blob, Packed>()
let blobless = false

// By name, since what a frame's storage gives is of the frame's own classes (device-db.ts).
const isA = (v: unknown, ...names: string[]) => names.includes(Object.prototype.toString.call(v).slice(8, -1))
export const refusesBlobs = (e: unknown) => isA(e, 'DOMException') && (e as DOMException).name === 'UnknownError' && /preparing Blob\/File data/i.test((e as DOMException).message)

/** A stored value as a Blob: a Blob as it is, kept bytes as a new Blob (which remembers them), else undefined. */
export function unpack(v: unknown): Blob | undefined {
  if (v instanceof Blob) return v
  if (isA(v, 'File')) { const { name, type, lastModified } = v as File; return new File([v as File], name, { type, lastModified }) }
  if (isA(v, 'Blob')) return new Blob([v as Blob], { type: (v as Blob).type })
  const p = v as Packed | null | undefined
  if (!p || !isA(p.bytes, 'ArrayBuffer') || typeof p.type !== 'string') return undefined
  const blob = new Blob([p.bytes], { type: p.type })
  packs.set(blob, p)
  return blob
}

/** What to hand storage for a Blob, inside a transaction (no waiting): its bytes where they are known, else the Blob. */
export const storable = (blob: Blob): Blob | Packed => packs.get(blob) ?? blob

async function pack(blob: Blob) {
  if (!packs.has(blob)) packs.set(blob, { bytes: await blob.arrayBuffer(), type: blob.type })
}

/**
 * Run a write that hands its Blobs to storage with `storable`. Where storage refuses Blobs, their bytes are read
 * first (outside any transaction) and the write runs again; once known, every later write reads them first. The
 * write must check, inside its own transaction, that nothing changed while the bytes were read.
 */
export async function withBlobs<T>(blobs: () => Array<Blob | null | undefined>, write: (again: boolean) => Promise<T>): Promise<T> {
  const prepare = async () => { for (const b of blobs()) if (b) await pack(b) }
  if (blobless) await prepare()
  try {
    return await write(false)
  } catch (e) {
    if (!refusesBlobs(e) || !blobs().some((b) => b && !packs.has(b))) throw e
    blobless = true
    await prepare()
    return write(true)
  }
}
