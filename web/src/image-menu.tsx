// An image's own menu, as on Discord (right click, or a long press on a phone): Copy Image,
// Save Image, then Copy Media Link and Open Media Link. A right click on a picture stops here
// and never opens its message's menu (Chat.tsx skips targets inside [data-media-menu]).

import { useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { appCan, invoke, native, shareOrigin } from './native.ts'
import { Sheet, usePress, type SheetSpec } from './Sheet.tsx'
import { isPhone } from './viewport.ts'

/** The link to the file as a browser sees it: in the app, on the hub's own address. */
export function mediaLink(url: string): string {
  const at = new URL(url, location.href)
  return at.origin === location.origin ? `${shareOrigin()}${at.pathname}${at.search}` : at.href
}

// The clipboard takes PNG: other formats are drawn onto a canvas first.
async function png(url: string): Promise<Blob> {
  const blob = await (await fetch(url)).blob()
  if (blob.type === 'image/png') return blob
  const bitmap = await createImageBitmap(blob)
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
  bitmap.close()
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not copy the image'))), 'image/png'))
}

export async function copyImage(url: string) {
  try {
    // The promise keeps the click's permission while the picture loads (Safari asks for that).
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png(url) })])
  } catch (error) {
    // A webview that refuses images on the clipboard: the app copies it, where it can.
    if (native && appCan('copy-image')) return invoke('copy_image', { url: new URL(url, location.href).pathname + new URL(url, location.href).search })
    throw error
  }
}

// The same path as the viewer's Download: a browser saves under the file's name; the app saves it to Downloads.
export function saveImage(url: string, name: string) {
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.rel = 'noopener'
  document.body.append(a)
  a.click()
  a.remove()
}

export function imageMenu(url: string, name: string, at: { x: number; y: number }): SheetSpec {
  // The store is fetched when needed: this file is also read where no browser is (message tests).
  const fail = (e: unknown) => void import('./store.ts').then(({ store }) => store.notice(e instanceof Error && e.message ? e.message : 'Could not copy the image'))
  // Discord marks only Open, with an arrow at its end; a phone's sheet lines its rows up on icons, so each has one there.
  const phone = isPhone()
  return {
    at,
    title: name,
    groups: [
      [
        { label: 'Copy Image', ...(phone ? { icon: 'image' as const } : {}), run: () => void copyImage(url).catch(fail) },
        { label: 'Save Image', ...(phone ? { icon: 'download' as const } : {}), run: () => saveImage(url, name) },
      ],
      [
        { label: 'Copy Media Link', ...(phone ? { icon: 'link' as const } : {}), run: () => void navigator.clipboard?.writeText(mediaLink(url)).catch(fail) },
        { label: 'Open Media Link', ...(phone ? { icon: 'external' as const } : { end: 'external' as const }), run: () => void window.open(mediaLink(url), '_blank', 'noopener') },
      ],
    ],
  }
}

const stop = (e: { stopPropagation: () => void }) => e.stopPropagation()

/** Handlers for a picture, and its menu while open. */
export function useImageMenu(image: { url: string; name: string } | null): { press: Record<string, unknown>; menu: ReactNode } {
  const [spec, setSpec] = useState<SheetSpec | null>(null)
  const press = usePress((at) => image && setSpec(imageMenu(image.url, image.name, at)))
  if (!image) return { press: {}, menu: null }
  return {
    press: {
      ...press,
      'data-media-menu': '',
      onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
        e.stopPropagation()
        press.onContextMenu(e)
      },
    },
    // On top of the viewer, and outside the message: its clicks reach neither.
    menu: spec && createPortal(<div className="media-menu" onClick={stop} onContextMenu={stop}><Sheet spec={spec} onClose={() => setSpec(null)} /></div>, document.body),
  }
}
