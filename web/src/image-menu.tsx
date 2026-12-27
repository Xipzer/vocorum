// An image's own menu, as on Discord (right click, or a long press on a phone): Copy Image,
// Save Image, then Copy Media Link and Open Media Link. A right click on a picture stops here
// and never opens its message's menu (Chat.tsx skips targets inside [data-media-menu]).

import { wholeFile } from './api.ts'
import { useRef, useState, type ReactNode } from 'react'
import { beginCopy, showCopyResult, textItem, type LateWords, type Words } from './clipboard.tsx'
import { attachmentPath, exportFile, saveInApp } from './media-export.tsx'
import { fileElsewhere } from './elsewhere.tsx'
import { grantGuard, store } from './store.ts'
import { createPortal } from 'react-dom'
import { appCan, invoke, native, shareOrigin } from './native.ts'
import { Sheet, usePress, type SheetSpec } from './Sheet.tsx'
import { isMobile } from './viewport.ts'
import { W } from './menu-words.ts'
import { openOutside } from './outside.ts'

/** The link to the file as a browser sees it: in the app, on the hub's own address. */
export function mediaLink(url: string): string {
  const at = new URL(url, location.href)
  return at.origin === location.origin ? `${shareOrigin()}${at.pathname}${at.search}` : at.href
}

/** The link that shows a text file in the browser: without the word the hub sends it as a download. */
export function textLink(url: string): string {
  const at = new URL(url, location.href)
  if (at.origin === location.origin) at.searchParams.set('inline', '1')
  return mediaLink(at.href)
}

/** Whether the page can read this picture itself, which copying, saving and drawing on it need: the hub's own, or one
 *  made here. One from elsewhere the browser shows and does not hand over; that is opened. */
export const readable = (url: string) => /^(blob|data):/.test(url) || new URL(url, location.href).origin === location.origin

// A picture's bytes, never from the address the page draws it from: a browser has one thing under an address, and once it has the
// bytes from there it has the picture no longer. What opens from it (the viewer, the editor) stood empty then until it had come
// once more. The hub takes no notice of the word added.
async function bytesOf(url: string): Promise<Blob> {
  const response = await wholeFile(url.startsWith('/attachments/') ? `${url}${url.includes('?') ? '&' : '?'}bytes=1` : url)
  if (!response.ok) throw new Error('Could not load this image')
  return response.blob()
}

// The clipboard takes PNG: other formats are drawn onto a canvas first.
async function png(url: string): Promise<Blob> {
  const blob = await bytesOf(url)
  if (blob.type === 'image/png') return blob
  const bitmap = await createImageBitmap(blob)
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
  bitmap.close()
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not copy the image'))), 'image/png'))
}

async function copyImage(url: string, current: () => boolean) {
  const path = attachmentPath(url)
  try {
    // The promise keeps the click's permission while the picture loads (Safari asks for that).
    const image = png(url).then(blob => {
      if (!current()) throw new Error('Access changed')
      return blob
    })
    void image.catch(() => {}) // The clipboard may reject before reading the data.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': image })])
  } catch (error) {
    // A webview that refuses images on the clipboard: the app copies it, where it can.
    if (current() && path && native && appCan('copy-image')) return invoke('copy_image', { path })
    throw error
  }
}

// The same path as the viewer's Download: a browser saves under the file's name; the app saves it to Downloads.
export function saveImage(url: string, name: string, source?: HTMLElement) {
  if (source && !source.isConnected) return
  if (saveInApp(url, name, source)) return
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.rel = 'noopener'
  document.body.append(a)
  a.click()
  a.remove()
}

function mediaCopyAttempt(source?: HTMLElement) {
  const latest = beginCopy(), viewer = store.viewerGuard(), granted = grantGuard()
  return () => latest() && viewer() && (source ? source.isConnected : granted())
}

async function copyMediaLink(url: string, source?: HTMLElement) {
  if (source && !source.isConnected) return
  const current = mediaCopyAttempt(source)
  try {
    await navigator.clipboard.writeText(mediaLink(url))
    if (current()) showCopyResult(true, 'Copied')
  } catch {
    if (current()) showCopyResult(false, 'Could not copy. Try again.')
  }
}

export async function copyPicture(url: string, name: string, source?: HTMLElement) {
  if (source && !source.isConnected) return
  const current = mediaCopyAttempt(source)
  try {
    await copyImage(url, current)
    if (current()) showCopyResult(true, 'Image copied')
  } catch {
    if (!current()) return
    if (!exportFile(url, name, current)) showCopyResult(false, 'Could not copy the image')
  }
}

/** What a picture can do beside copying and saving, where it stands. */
export type PictureActions = { forward?: () => void; /** Opens it in this chat's Workspace. */ show?: () => void; draw?: () => void }

// Moving pictures would lose their movement, and drawings of lines their lines.
const DRAWABLE = /\.(png|jpe?g|webp|heic|heif|bmp|avif)$/i

/** The picture as a file, for the editor. */
export async function pictureFile(url: string, name: string): Promise<File> {
  const blob = await bytesOf(url)
  return new File([blob], name, { type: blob.type })
}

export function imageMenu(url: string, name: string, at: { x: number; y: number }, source?: HTMLElement, { forward, show, draw }: PictureActions = {}, next?: (spec: SheetSpec) => void): SheetSpec {
  const copy = () => copyPicture(url, name, source)
  // Discord marks only Open, with an arrow at its end; a phone's and an iPad's sheet line their rows up on icons, so each has one there.
  const phone = isMobile(), ours = readable(url)
  return {
    at,
    title: name,
    groups: [
      [
        ...(ours ? [
          { label: W.copyImage, duringTap: true, ...(phone ? { icon: 'image' as const } : {}), run: () => void copy() },
          { label: 'Save Image', duringTap: true, ...(phone ? { icon: 'download' as const } : {}), run: () => saveImage(url, name, source) },
        ] : []),
        ...(forward ? [{ label: 'Forward', icon: 'forward' as const, run: forward }] : []),
        ...(draw && ours && DRAWABLE.test(name) ? [{ label: 'Draw and Send Back', ...(phone ? { icon: 'pencil' as const } : {}), run: draw }] : []),
        // A computer has it as a button on the picture under the pointer.
        ...(phone && show ? [{ label: 'Open in Workspace', icon: 'sidebar' as const, run: show }] : []),
        ...(show && next ? fileElsewhere(url, next, at).map(({ icon, ...row }) => (phone ? { ...row, icon } : row)) : []),
      ],
      [
      { label: W.copyMediaLink, duringTap: true, ...(phone ? { icon: 'link' as const } : {}), run: () => void copyMediaLink(url, source) },
        { label: W.openMediaLink, duringTap: true, ...(phone ? { icon: 'external' as const } : { end: 'external' as const }), run: () => void openOutside(mediaLink(url)) },
      ],
    ],
  }
}

const stop = (e: { stopPropagation: () => void }) => e.stopPropagation()

/** Pictures and file rows own their presses instead of opening the message menu. */
export function useImageMenu(image: { url: string; name: string } | null, actions?: PictureActions) {
  // One still in the box is only on this device: there is no address to copy or open, and no request may read it.
  return useMediaMenu(image && !image.url.startsWith('blob:') ? (at, source, next) => imageMenu(image.url, image.name, at, source, actions, next) : null)
}

export function useFileMenu(url: string, name: string, show: (() => void) | null | undefined, words: Words | LateWords) {
  return useMediaMenu((at, source, next) => ({
    at, title: name,
    groups: [[
      ...(show ? [{ label: 'Open in Workspace', icon: 'file' as const, run: show }, ...fileElsewhere(url, next, at)] : []),
      { label: 'Download', duringTap: true, icon: 'download', run: () => saveImage(url, name, source) },
      ...textItem(words),
      { label: 'Copy File Link', duringTap: true, icon: 'link', run: () => void copyMediaLink(url, source) },
    ]],
  }))
}

function useMediaMenu(make: ((at: { x: number; y: number }, source: HTMLElement | undefined, next: (spec: SheetSpec) => void) => SheetSpec) | null) {
  const [spec, setSpec] = useState<SheetSpec | null>(null)
  const source = useRef<HTMLElement | undefined>(undefined)
  const press = usePress(at => make && setSpec(make(at, source.current, setSpec)))
  if (!make) return { press: {} as Record<string, unknown>, menu: null, open: undefined }
  return {
    open: (e: React.MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation()
      const target = e.currentTarget, r = target.getBoundingClientRect()
      setSpec(make({ x: r.left, y: r.bottom }, target, setSpec))
    },
    press: {
      ...press,
      'data-media-menu': '',
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
        source.current = e.currentTarget
        e.stopPropagation()
        press.onPointerDown(e)
      },
      onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
        source.current = e.currentTarget
        e.stopPropagation()
        press.onContextMenu(e)
      },
    },
    // On top of the viewer, and outside the message: its clicks reach neither.
    menu: spec && createPortal(<div className="media-menu" onClick={stop} onContextMenu={stop}><Sheet spec={spec} onClose={() => setSpec(null)} /></div>, document.body),
  }
}
