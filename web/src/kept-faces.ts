// The small pictures of people, machines and servers, kept on the device: an app that starts, or has no hub in reach,
// draws them in its first frame. The iPhone and iPad app keeps nothing of the hub's by itself, so each start asked for
// all of them again, and with no network there were letters.
//
// One picture an address, told apart by its version (`?v=`). A new version is loaded behind the old one, which stays
// until it is there. Only what the hub's state names for the person signed in here is kept: what he may no longer
// see, and what has been taken away, goes with the next state. All of it goes with his chats (message-cache.ts).

import { useSyncExternalStore } from 'react'
import { keptDb, onBytesLost } from './device-db.ts'

const DB = 'vocorum-faces'
const STORE = 'faces'
// The hub takes a picture of up to 4 MB.
const MAX_ONE = 4_200_000
const MAX_ALL = 12_000_000
// Unpacked, a picture is many times its bytes, and WebKit lets go of none that is held: twenty of 1024 px were 87 MB.
const MAX_HELD_ONE = 512 * 512 * 4
const MAX_HELD = 16_000_000

/** `sure`: the hub says these bytes are that version for good. Others are looked at again once a start, by their `tag`. */
type Kept = { owner: string; path: string; src: string; type: string; bytes: ArrayBuffer; sure: boolean; tag?: string }
// `image`: held where there is room, so that the browser has it decoded and an element made for the same address shows it at once.
type Face = Kept & { url: string; image?: HTMLImageElement }

let owner: string | null = null
let generation = 0
/** What the hub's state names now, by address. Undefined until the hub has said it. */
let named: Map<string, string> | undefined
const faces = new Map<string, Face>()
const loading = new Set<string>()
const refused = new Set<string>()
const looked = new Set<string>()
/** Would not load: how often it was tried, and whether it is left alone for now. */
const tries = new Map<string, { n: number; rest: boolean }>()
const AGAIN_MS = [2_000, 5_000, 15_000, 60_000]
/** Asked for before the hub's state was read. */
const early = new Set<string>()
const listeners = new Set<() => void>()
const tell = () => { for (const l of listeners) l() }
let ready: Promise<void> = Promise.resolve()

const available = () => typeof indexedDB !== 'undefined'
const { open: database, drop } = keptDb(DB, 1, (r) => void r.result.createObjectStore(STORE, { keyPath: ['owner', 'path'] }), true)
const pathOf = (src: string) => src.split('?')[0]!
const versioned = (src: string) => src.includes('?v=')

async function change(run: (store: IDBObjectStore) => void) {
  const tx = (await database()).transaction(STORE, 'readwrite')
  run(tx.objectStore(STORE))
  await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error) })
}

const held = new Set<HTMLImageElement>()
const unpacked = (image: HTMLImageElement) => image.naturalWidth * image.naturalHeight * 4
function release({ url, image }: Pick<Face, 'url' | 'image'>) {
  if (image) held.delete(image)
  URL.revokeObjectURL(url.split('#')[0]!)
}
async function draw(kept: Kept): Promise<Face> {
  // Its own address goes along behind the `#`, so an element still says whose picture it draws, and which version.
  const url = `${URL.createObjectURL(new Blob([kept.bytes], { type: kept.type }))}#${kept.src}`, image = new Image()
  try {
    await new Promise((done, fail) => { image.onload = done; image.onerror = fail; image.src = url })
    const size = unpacked(image)
    if (size > MAX_HELD_ONE || [...held].reduce((n, i) => n + unpacked(i), size) > MAX_HELD) return { ...kept, url }
    held.add(image)
    await image.decode()
  } catch (e) { release({ url, image }); throw e }
  return { ...kept, url, image }
}
function put(face: Face) {
  const was = faces.get(face.path)
  faces.set(face.path, face)
  // An element that shows the old one has it decoded; one still to load it takes the new address in this same turn.
  if (was) setTimeout(() => release(was), 10_000)
}
function lose(path: string) {
  const was = faces.get(path)
  if (was) release(was)
  faces.delete(path)
}

/** The faces of `who` are read, as the app loads. Anybody else's go. */
export function openFaces(who: string) {
  if (!available() || owner === who) return ready
  const mine = ++generation
  for (const path of faces.keys()) lose(path)
  for (const set of [loading, refused, looked, early, tries]) set.clear()
  named = undefined
  owner = who
  ready = (async () => {
    const all = await new Promise<Kept[]>((resolve, reject) => {
      void change((store) => {
        const read = store.getAll()
        read.onsuccess = () => {
          for (const k of read.result as Kept[]) if (k.owner !== who) store.delete([k.owner, k.path])
          resolve((read.result as Kept[]).filter((k) => k.owner === who))
        }
      }).catch(reject)
    })
    await Promise.allSettled(all.map(async (kept) => {
      const face = await draw(kept)
      if (mine !== generation || faces.has(face.path) || (named && !named.has(face.path))) return release(face)
      put(face)
    }))
    if (mine === generation) tell()
  })().catch(() => {})
  return ready
}

/** Waits (at most `ms`) for them to be read. */
export const facesRead = (ms = 150) => Promise.race([ready, new Promise<void>((done) => setTimeout(done, ms))])

/** The hub's state names these pictures for `who`: nothing else is kept. */
export function nameFaces(who: string, sources: Iterable<string>) {
  void openFaces(who)
  const now = new Map([...sources].filter(versioned).map((src) => [pathOf(src), src]))
  if (named?.size === now.size && [...now].every(([path, src]) => named!.get(path) === src)) return
  named = now
  for (const src of early) keepFace(src)
  early.clear()
  const gone = [...faces.keys()].filter((path) => !named!.has(path))
  for (const path of gone) lose(path)
  if (gone.length) tell()
  // Also what lies on the device and was not drawn.
  if (available()) void change((store) => {
    const keys = store.getAllKeys()
    keys.onsuccess = () => { for (const key of keys.result as Array<[string, string]>) if (owner === who && key[0] === who && !named?.has(key[1])) store.delete(key) }
  }).catch(() => {})
}

/** It is wanted on the device: the picture at this address, of the version it names. */
export function keepFace(src: string) {
  if (!named) return void early.add(src)
  const path = pathOf(src)
  let was = faces.get(path)
  if (!owner || !available() || named.get(path) !== src || loading.has(src) || tries.get(src)?.rest || (was?.src === src && (was.sure || looked.has(src)))) return
  const who = owner, mine = generation
  const current = () => mine === generation && named?.get(path) === src
  loading.add(src)
  looked.add(src)
  void (async () => {
    await ready
    was = faces.get(path)
    if (!current() || (was?.src === src && was.sure)) return
    // Never what the browser has of this address by itself: a version that is not the picture's bytes can come back with
    // others. The tag goes in the address: WebKit never gives a script the answer to an `if-none-match` of its own.
    const tag = was?.src === src ? was.tag?.replaceAll('"', '') : undefined
    const answer = await fetch(tag ? `${src}&have=${tag}` : src, { credentials: 'same-origin', cache: tag ? 'no-store' : 'no-cache' })
    if (answer.status === 204) return void tries.delete(src)
    const type = answer.headers.get('content-type') ?? ''
    // No longer there, or not for him any more.
    if ([401, 403, 404].includes(answer.status) && current()) {
      refused.add(src)
      if (was) lose(path), void change((store) => void store.delete([who, path])).catch(() => {})
      return
    }
    if (!answer.ok || !type.startsWith('image/')) throw new Error('No picture')
    const bytes = await answer.arrayBuffer(), sure = /\bimmutable\b/.test(answer.headers.get('cache-control') ?? ''), etag = answer.headers.get('etag') ?? undefined
    if (!current() || bytes.byteLength > MAX_ONE) return
    const face = await draw({ owner: who, path, src, type, bytes, sure, tag: etag })
    // Asked here, with nothing waited for before it is counted: many arrive together on a first start.
    const all = [...faces.values()].reduce((n, f) => n + (f.path === path ? 0 : f.bytes.byteLength), bytes.byteLength)
    if (!current() || all > MAX_ALL) return release(face)
    tries.delete(src)
    put(face)
    await change((store) => { if (current()) store.put({ owner: who, path, src, type, bytes, sure, tag: etag } satisfies Kept) })
  })().catch(() => {
    if (!current()) return
    looked.delete(src)
    const n = tries.get(src)?.n ?? 0, own = { n: n + 1, rest: true }
    tries.set(src, own)
    if (n < AGAIN_MS.length) setTimeout(() => {
      if (mine !== generation || tries.get(src) !== own) return
      own.rest = false
      keepFace(src)
    }, AGAIN_MS[n])
  }).finally(() => { if (mine === generation) { loading.delete(src); tell() } })
}

/** What to draw for a picture's address: what is kept of it, also while a newer version loads, else the address itself. */
function faceNow(src: string) {
  const face = versioned(src) && !refused.has(src) ? faces.get(pathOf(src)) : undefined
  return face ? face.url : src
}
/** The address to draw a picture from. One kept is asked for again only when it is another version. */
export function useFace(src: string | null | undefined): string | null {
  return useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => (src ? faceNow(src) : null))
}

/** The kept copy at `url` would not draw: the hub's own is asked for. */
export function faceLost(url: string) {
  for (const [path, face] of faces) if (face.url === url) { lose(path); looked.delete(face.src); tell(); return }
}
/** The hub is back: what would not load has another go. */
export function retryFaces() {
  refused.clear()
  tries.clear()
}
/** The hub says the picture at `path` may have changed under the same version. */
export function faceChanged(path: string) {
  const face = faces.get(path)
  retryFaces()
  if (!face || face.sure) return
  looked.delete(face.src)
  keepFace(face.src)
}

/** The device's store had to be opened anew, and no Blob made before can be read: each is made again from its bytes. */
onBytesLost(() => {
  const mine = generation
  for (const face of [...faces.values()]) void draw(face).then((again) => {
    if (mine !== generation || faces.get(face.path) !== face) return release(again)
    put(again)
    tell()
  }, () => {})
})

/** Signed out, or no longer allowed in. */
export async function forgetFaces() {
  generation++
  owner = null
  named = undefined
  for (const path of faces.keys()) lose(path)
  tell()
  if (available()) await drop()
}
