// A file goes to the hub in parts and goes on where it stopped: after a lost line, a reload or a new start of the
// app. As one request it began at its first byte each time, and on a poor line it never ended (a picture
// took 17 minutes). The app does the same for a photo of its library (apps/desktop/src-tauri/src/parts.rs).
import { ApiError, type Attachment } from './api.ts'
import { native } from './native.ts'
import { bytesFrom } from './unreadable-file.ts'

/** The hub's word for it, among its features. */
export const PARTS = 'upload-parts'
const SMALLEST = 256 * 1024
/** A smaller file goes whole. */
export const PARTS_FROM = SMALLEST
// The app's web view hands a body to the app whole.
const LARGEST = native ? 1024 * 1024 : 4 * 1024 * 1024
/** The smallest part in this time is 3 KB a second. */
const PART_WAIT = 90_000

/** Larger parts while one takes under a second, smaller when one takes long: little is lost with a line that goes. */
export const nextPart = (size: number, tookMs: number, largest = LARGEST) => tookMs < 1_000 ? Math.min(size * 2, largest) : tookMs < 8_000 ? size : Math.max(size / 2, SMALLEST)

// The same file under another name is another upload: the hub takes the name when it begins.
const mark = (text: string) => { let h = 0; for (const c of text) h = (Math.imul(h, 31) + c.codePointAt(0)!) >>> 0; return h.toString(36).padStart(7, '0') }
/** What the hub knows an upload by: this file of this message box, under this name. It stands in an address, so it
 *  does not say the name: of the box's key only the random end (draft.ts). */
export const partsKey = (key: string, name: string) => `${key.slice(key.lastIndexOf('-') + 1).replace(/[^A-Za-z0-9:_-]/g, '-').slice(-80)}:${mark(key + name)}`

/** `moved`: told how far this one request's body has gone, 0 to 1, where the web view can say. */
type Ask = <T>(path: string, init: RequestInit, moved?: (part: number) => void) => Promise<T>

/** What a voice note says of itself, for a hub that takes one in parts. */
export type Spoken = { durationSecs: number; waveform: string }
/** `wait`: starts the caller's limit again (api.ts `within`); `ask` ends with it. `hub`: told the hub's name for this upload and how much the hub has, as it begins
 *  and after each part; the first time also what makes the hub let go of it, and the attachment it will be: it is not said to be whole before that is dealt with. */
export async function sendParts(file: Blob, key: string, headers: Record<string, string>, ask: Ask, wait: (ms: number) => void, progress?: (part: number) => void, hub?: (upload: string, have: number, drop?: (ask: Ask) => void, attachment?: string) => unknown, voice?: Spoken): Promise<Attachment> {
  wait(PART_WAIT)
  // In the address, as an app up to 0.2.97 hands on no headers but those it knows; the headers are for an older hub.
  const said = { key, size: String(file.size), ...(voice && { voice: '1', durationSecs: String(voice.durationSecs), waveform: voice.waveform }) }
  const known = await ask<{ id: string; have: number; attachment?: string }>(`/client/uploads/parts?${new URLSearchParams(said)}`, { method: 'POST', headers: { ...headers, 'x-size': String(file.size), 'x-upload-key': key } })
  const at = `/client/uploads/parts/${encodeURIComponent(known.id)}`
  // The device writes that down: on a phone it took longer than the first bytes, which need not wait for it.
  const written = hub?.(known.id, known.have, (ask) => void ask(at, { method: 'DELETE' }).catch(() => {}), known.attachment)
  // A part that fails first ends this, and nobody waits for it then.
  void Promise.resolve(written).catch(() => {})
  let have = known.have, size = SMALLEST
  // The hub can say that it has less, or more, than it said before (an answer got lost); not without an end.
  for (let corrected = 0; ;) {
    if (have) progress?.(Math.min(1, have / file.size))
    const began = performance.now()
    try {
      if (have >= file.size) {
        await written
        wait(PART_WAIT + 30_000) // It makes sure of its disk first.
        return await ask<Attachment>(`${at}/done`, { method: 'POST' })
      }
      wait(PART_WAIT)
      const from = have, part = await bytesFrom(file, have, have + size)
      have = (await ask<{ have: number }>(`${at}?at=${have}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: part }, (gone) => {
        wait(PART_WAIT)
        progress?.(Math.min(1, (from + gone * part.byteLength) / file.size))
      })).have
      hub?.(known.id, have)
      size = nextPart(size, performance.now() - began)
    } catch (e) {
      const said = e instanceof ApiError && e.status === 409 ? (e.body as { have?: unknown } | undefined)?.have : undefined
      if (typeof said !== 'number' || ++corrected > 20) throw e
      have = said
    }
  }
}
