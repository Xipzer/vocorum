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
  }))

/** A page's size in CSS pixels at scale 1 (a point is a pixel). */
export type PageSize = { width: number; height: number }
export type PdfDoc = {
  sizes: PageSize[]
  /** Page `n` (from 1) drawn `pixels` wide, as an address the viewer can show; revoked by close(). */
  draw: (n: number, pixels: number) => Promise<string>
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
  const made: string[] = []
  const drawn = new Map<string, Promise<string>>()
  let closed = false
  const draw = (n: number, pixels: number) => {
    const width = Math.min(MOST, Math.max(200, Math.round(pixels)))
    const key = `${n}:${width}`
    let job = drawn.get(key)
    if (!job) {
      job = (async () => {
        const page = await doc.getPage(n)
        const view = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width })
        const canvas = document.createElement('canvas')
        canvas.width = Math.round(view.width)
        canvas.height = Math.round(view.height)
        const ctx = canvas.getContext('2d')!
        // Paper is white whatever the theme, as a printed page is: the one --paper token, which the
        // page's own ground in the column takes too (01-tokens-base.css).
        ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--paper').trim()
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        await page.render({ canvasContext: ctx, viewport: view }).promise
        const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The page could not be drawn'))), 'image/png'))
        canvas.width = canvas.height = 0
        const src = URL.createObjectURL(blob)
        if (closed) URL.revokeObjectURL(src)
        else made.push(src)
        return src
      })()
      drawn.set(key, job)
    }
    return job
  }
  return {
    sizes,
    draw,
    close: () => {
      closed = true
      for (const src of made) URL.revokeObjectURL(src)
      void doc.destroy()
    },
  }
}
