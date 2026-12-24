// A file of a message he sent, put aside in the iPhone and iPad app while the page sends it. He puts the phone away, the
// page stands still, and iOS sends what is left of the file (the app's away.rs); the hub then sends the message
// (when-uploaded.ts). A photo of the phone's library the app reads itself: nothing of it goes through here.
import { appCan, invoke, invokeBytes } from './native.ts'
import { bytesFrom } from './unreadable-file.ts'

/** The app's word for it (/app/info). */
const AWAY = 'away-files'
const PIECE = 1024 * 1024

// How far the hub is with each upload, by its own word: what it has need not be put aside.
const reached = new Map<string, number>()
export const hubReached = (upload: string, have: number) => { if (appCan(AWAY)) reached.set(upload, have) }

// `piece`: the one on its way to the app.
const aside = new Map<string, { stop: boolean; piece?: Promise<void> }>()
// One file after the other: several at once would only take each other's time from the upload.
let line = Promise.resolve()

/** Once for each upload. Where it does not work out the file goes up as long as the page runs, as in a browser. */
export function putAside(upload: string, file: Blob) {
  if (!appCan(AWAY) || aside.has(upload)) return
  const one: { stop: boolean; piece?: Promise<void> } = { stop: false }
  aside.set(upload, one)
  line = line.then(async () => {
    const from = reached.get(upload) ?? 0
    for (let at = from; at < file.size; at += PIECE) {
      if (one.stop) return
      const bytes = await bytesFrom(file, at, Math.min(at + PIECE, file.size))
      if (one.stop) return
      one.piece = invokeBytes('away_keep', bytes, { 'x-upload': upload, 'x-from': String(from), 'x-at': String(at), 'x-size': String(file.size) })
      await one.piece
    }
  }).catch(() => invoke('away_let_go', { upload }).catch(() => {}))
}

/** It is up, or not wanted any more. When this answers iOS sends nothing of it; an error: it may still. */
export async function letGoAside(upload: string) {
  if (!appCan(AWAY)) return
  const one = aside.get(upload)
  if (one) one.stop = true
  // A piece that arrived after the word to let go would put the file aside again.
  await one?.piece?.catch(() => {})
  if (aside.get(upload) === one) aside.delete(upload)
  reached.delete(upload)
  await invoke('away_let_go', { upload })
}
