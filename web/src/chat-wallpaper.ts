// A picture of his own behind the chat, on this device: picked from the device, made no larger
// than a screen needs, and kept in this browser (it never goes to the hub). The theme's chat
// colour is drawn over it (--chat-wallpaper-dim) so text keeps its contrast. It says something
// about the person, so sign-out removes it (signout.ts).

import { useSyncExternalStore } from 'react'
import { dropDb, onBytesLost, openDb } from './device-db.ts'
import { storable, unpack, withBlobs } from './idb-blobs.ts'
import { fromOtherWindow } from './other-window.ts'

const DB = 'vocorum-wallpaper'
const STORE = 'picture'
const ON = 'chatWallpaper'
const DIM = 'chatWallpaperDim'
/** How much of the chat's own colour covers the picture, in percent. */
export const WALLPAPER_DIMS = [55, 65, 75, 85, 95] as const
// The kept picture covers the screen in either orientation: its short edge reaches the device's
// longest side in device pixels (an iPhone's 844 at 3x is 2532), so the chat's cover never
// stretches it. A picture smaller than that is kept at its own size. No short edge above 4096, no
// long edge above 8192 and no canvas larger than iOS Safari draws (4096 x 4096 pixels): a panorama
// loses the ends of its long edge to fit, never so many that it is narrower than the screen's shape.
const SHORT_EDGE = 4096
const LONG_EDGE = 8192
const MOST_PIXELS = 4096 * 4096

let url: string | null = null
const listeners = new Set<() => void>()
const tell = () => {
  for (const l of listeners) l()
}

const database = () => openDb(DB, 1, (r) => void r.result.createObjectStore(STORE))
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

/**
 * The part of a width x height picture to keep and the size to keep it at, for a screen whose
 * sides are `long` and `short` device pixels.
 */
export function wallpaperFit(width: number, height: number, long: number, short: number) {
  const across = Math.min(width, height), along = Math.max(width, height)
  const shape = along / across
  const edge = Math.floor(Math.min(long, SHORT_EDGE, across, Math.sqrt(MOST_PIXELS / Math.min(shape, long / short))))
  const length = Math.min(Math.floor(edge * shape), Math.floor(MOST_PIXELS / edge), LONG_EDGE)
  const cut = Math.round(length / edge * across)
  const crop = width >= height ? { x: Math.round((width - cut) / 2), y: 0, w: cut, h: height } : { x: 0, y: Math.round((height - cut) / 2), w: width, h: cut }
  return { crop, width: width >= height ? length : edge, height: width >= height ? edge : length }
}

/** The picture as the chat draws it: enough for this screen, as a JPEG. */
async function fitted(file: Blob) {
  const image = await createImageBitmap(file)
  const sides = [screen.width, screen.height].map((n) => Math.round(n * devicePixelRatio))
  const fit = wallpaperFit(image.width, image.height, Math.max(...sides), Math.min(...sides))
  const canvas = document.createElement('canvas')
  canvas.width = fit.width
  canvas.height = fit.height
  canvas.getContext('2d')!.drawImage(image, fit.crop.x, fit.crop.y, fit.crop.w, fit.crop.h, 0, 0, canvas.width, canvas.height)
  image.close()
  try {
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The picture could not be read.'))), 'image/jpeg', 0.85))
  } finally {
    canvas.width = canvas.height = 0
  }
}

export async function setWallpaper(file: Blob) {
  await keep(await fitted(file))
}
async function keep(blob: Blob) {
  await store(blob)
  // Set anew also where one was: another window of this device hears of a change only.
  localStorage.removeItem(ON)
  localStorage.setItem(ON, 'on')
  show(blob)
}
/** Answers how to put the same picture back. */
export async function removeWallpaper(): Promise<(() => Promise<void>) | undefined> {
  const reading = stored().catch(() => undefined)
  localStorage.removeItem(ON)
  show(null)
  const was = await reading
  await store(null)
  return was && (() => keep(was))
}
export function setWallpaperDim(dim: number) {
  localStorage.setItem(DIM, String(dim))
  if (url) document.documentElement.style.setProperty('--chat-wallpaper-dim', `${dim}%`)
  tell()
}
/** Sign out: the picture goes with the account's other things. */
export async function forgetWallpaper() {
  show(null)
  await dropDb(DB)
}

/** The picture's address while one is set (for its preview in Settings), else null. */
export const useWallpaper = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => url)

const showKept = () => { if (typeof indexedDB !== 'undefined' && typeof localStorage !== 'undefined' && localStorage.getItem(ON) === 'on') void stored().then((blob) => blob && show(blob), () => {}) }
showKept()
onBytesLost(showKept)
fromOtherWindow([ON], () => (localStorage.getItem(ON) === 'on' ? showKept() : show(null)))
fromOtherWindow([DIM], () => setWallpaperDim(savedWallpaperDim()))
