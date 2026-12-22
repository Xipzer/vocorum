// A PDF's pages as pictures, drawn on this device by pdf.js (bundled, never from a CDN, so it works
// offline and in the apps, whose web views have no PDF viewer of their own). Each page becomes a
// picture the app's one viewer opens (Lightbox in Media.tsx: its zoom, pinch and stepping), so a
// PDF needs no second viewer. pdf.js and its worker load only when a PDF is first shown.

import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs')
let lib: Promise<PdfJs> | null = null
const load = () =>
  (lib ??= import('pdfjs-dist/legacy/build/pdf.mjs').then((m) => {
    m.GlobalWorkerOptions.workerSrc = workerUrl
    return m
  }).catch((e) => {
    // Not kept: the next try asks for it again.
    lib = null
    throw e
  }))

/** A page's size in CSS pixels at scale 1 (a point is a pixel). */
export type PageSize = { width: number; height: number }
export type PdfDoc = {
  sizes: PageSize[]
  /** The caller owns the drawing until it leaves the screen. */
  draw: (n: number, pixels: number, signal: AbortSignal) => Promise<string>
  close: () => void
}

// The widest a page is drawn: enough to zoom into on a large screen, small enough for a phone's memory.
const MOST = 3200

export async function openPdf(url: string): Promise<PdfDoc> {
  const pdfjs = await load()
  const task = pdfjs.getDocument({
    url,
    withCredentials: true,
    isEvalSupported: false,
    // Fonts a PDF names but does not carry, and the character maps of CJK text: bundled with the app
    // under /assets/ (vite.config.ts), in a folder named by pdf.js's version, so they are kept on
    // the device with the rest of the app and never go stale.
    standardFontDataUrl: `/assets/pdfjs-${pdfjs.version}/standard_fonts/`,
    cMapUrl: `/assets/pdfjs-${pdfjs.version}/cmaps/`,
    cMapPacked: true,
  })
  const doc = await task.promise
  const sizes: PageSize[] = []
  for (let n = 1; n <= doc.numPages; n++) {
    const view = (await doc.getPage(n)).getViewport({ scale: 1 })
    sizes.push({ width: view.width, height: view.height })
  }
  const draw = async (n: number, pixels: number, signal: AbortSignal) => {
    const page = await doc.getPage(n)
    signal.throwIfAborted()
    const size = sizes[n - 1]!
    const view = page.getViewport({ scale: Math.min(pixels / size.width, MOST / Math.max(size.width, size.height)) })
    const canvas = document.createElement('canvas')
    try {
      canvas.width = Math.max(1, Math.round(view.width))
      canvas.height = Math.max(1, Math.round(view.height))
      // Every page is read back as a PNG. Prefer a readback canvas: on WebKit the
      // accelerated path applied the page scale twice to a decoded scan, moving
      // the picture away from the text even though drawImage had the right bounds.
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--paper').trim()
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      const rendering = page.render({ canvasContext: ctx, viewport: view })
      const cancel = () => rendering.cancel()
      signal.addEventListener('abort', cancel)
      try { await rendering.promise } finally { signal.removeEventListener('abort', cancel) }
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('The page could not be drawn')), 'image/png'))
      signal.throwIfAborted()
      const src = URL.createObjectURL(blob)
      signal.addEventListener('abort', () => URL.revokeObjectURL(src), { once: true })
      return src
    } finally {
      canvas.width = canvas.height = 0
      page.cleanup()
    }
  }
  return { sizes, draw, close: () => { void doc.destroy() } }
}
