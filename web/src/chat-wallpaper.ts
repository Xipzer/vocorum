// A picture of his own behind the chat, on this device: picked from the device, made no larger
// than a screen needs, and kept in this browser (it never goes to the hub). The theme's chat
// colour is drawn over it (--chat-wallpaper-dim) so text keeps its contrast. It says something
// about the person, so sign-out removes it (signout.ts).

import { useSyncExternalStore } from 'react'
import { storable, unpack, withBlobs } from './idb-blobs.ts'

const DB = 'vocorum-wallpaper'
const STORE = 'picture'
const ON = 'chatWallpaper'
const DIM = 'chatWallpaperDim'
/** How much of the chat's own colour covers the picture, in percent. */
export const WALLPAPER_DIMS = [55, 65, 75, 85, 95] as const
const LONG_EDGE = 2560

let url: string | null = null
const listeners = new Set<() => void>()
const tell = () => {
  for (const l of listeners) l()
}

function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open(DB, 1)
    r.onupgradeneeded = () => r.result.createObjectStore(STORE)
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
}
async function store(blob: Blob | null) {
  const db = await database()
  try {
    await withBlobs(() => [blob], () => new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      if (blob) tx.objectStore(STORE).put(storable(blob), 'chat')
      else tx.objectStore(STORE).delete('chat')
      tx.oncomplete = () => resolve()
      // A request's error comes before the transaction's: wait for the rollback, which carries it.
      tx.onabort = () => reject(tx.error)
    }))
  } finally { db.close() }
}
async function stored() {
  const db = await database()
  const blob = await new Promise<Blob | undefined>((resolve, reject) => {
    const r = db.transaction(STORE).objectStore(STORE).get('chat')
    r.onsuccess = () => resolve(unpack(r.result))
    r.onerror = () => reject(r.error)
  })
  db.close()
  return blob
}

export const savedWallpaperDim = (): number => {
  const n = Number(localStorage.getItem(DIM))
  return (WALLPAPER_DIMS as readonly number[]).includes(n) ? n : 85
}

function show(blob: Blob | null) {
  const root = document.documentElement
  if (url) URL.revokeObjectURL(url)
  url = blob ? URL.createObjectURL(blob) : null
  if (url) {
    root.dataset['wallpaper'] = 'on'
    root.style.setProperty('--chat-wallpaper', `url("${url}")`)
    root.style.setProperty('--chat-wallpaper-dim', `${savedWallpaperDim()}%`)
  } else {
    delete root.dataset['wallpaper']
    root.style.removeProperty('--chat-wallpaper')
    root.style.removeProperty('--chat-wallpaper-dim')
  }
  tell()
}

/** The picture as the chat draws it: at most a screen's size, as a JPEG. */
async function fitted(file: Blob) {
  const image = await createImageBitmap(file)
  const scale = Math.min(1, LONG_EDGE / Math.max(image.width, image.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(image.width * scale)
  canvas.height = Math.round(image.height * scale)
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
  image.close()
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The picture could not be read.'))), 'image/jpeg', 0.85))
}

export async function setWallpaper(file: Blob) {
  const blob = await fitted(file)
  await store(blob)
  localStorage.setItem(ON, 'on')
  show(blob)
}
export async function removeWallpaper() {
  localStorage.removeItem(ON)
  show(null)
  await store(null)
}
export function setWallpaperDim(dim: number) {
  localStorage.setItem(DIM, String(dim))
  if (url) document.documentElement.style.setProperty('--chat-wallpaper-dim', `${dim}%`)
  tell()
}
/** Sign out: the picture goes with the account's other things. */
export async function forgetWallpaper() {
  show(null)
  await new Promise<void>((resolve) => {
    const r = indexedDB.deleteDatabase(DB)
    r.onsuccess = r.onerror = r.onblocked = () => resolve()
  })
}

/** The picture's address while one is set (for its preview in Settings), else null. */
export const useWallpaper = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => url)

if (typeof indexedDB !== 'undefined' && typeof localStorage !== 'undefined' && localStorage.getItem(ON) === 'on') void stored().then((blob) => blob && show(blob), () => {})
