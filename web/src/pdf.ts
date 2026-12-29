// A PDF's pages as pictures, drawn on this device by pdf.js (bundled, never from a CDN, so it works
// offline and in the apps, whose web views have no PDF viewer of their own). Each page becomes a
// picture the app's one viewer opens (Lightbox in Media.tsx: its zoom, pinch and stepping), so a
// PDF needs no second viewer. pdf.js and its worker load only when a PDF is first shown.

import { keptFiles } from './api.ts'
import { askPart, FIRST, patiently } from './arrival.ts'
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs')
let lib: Promise<PdfJs> | null = null
const load = () =>
  (lib ??= import('pdfjs-dist/legacy/build/pdf.mjs').then(async (m) => {
    // Its worker is asked for again by nobody once it did not come: it is here before the first PDF wants it.
    const worker = await fetch(workerUrl)
    if (!worker.ok) throw new Error(String(worker.status))
    await worker.arrayBuffer()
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
  /** Of a long file's pages, as the first until each is drawn (`sized`): asking every page for its size takes a weak line half a minute. */
  sizes: PageSize[]
  /** The caller owns the drawing until it leaves the screen. */
  draw: (n: number, pixels: number, signal: AbortSignal) => Promise<string>
  /** What page `n` says, and where on it, as shares of its size. */
  words: (n: number) => Promise<PageWords>
  close: () => void
}
/** `boxes`: where the letters from one to the other stand, a box for each piece they lie in. */
export type PageWords = { text: string; boxes: (from: number, to: number) => PageBox[] }
export type PageBox = { left: number; top: number; width: number; height: number }

// The widest a page is drawn: enough to zoom into on a large screen, small enough for a phone's memory.
const MOST = 3200
// So large a file is here whole soon after it is opened, for a line that goes; of a longer one only the pages he comes to.
const AHEAD = 8 * 1024 * 1024

/** `tries`: how often a part of it is asked for. Left out: until it is here, the hub says no or it is `gone`. `told`: whether the line does not answer. */
export async function openPdf(url: string, { tries, told, gone, sized }: { tries?: number; told?: (away: boolean) => void; gone?: AbortSignal; /** A page is of another size than was thought: all as they are now. */ sized?: (sizes: PageSize[]) => void } = {}): Promise<PdfDoc> {
  const ends = new AbortController()
  gone?.addEventListener('abort', () => ends.abort())
  const patient = <T>(ask: () => Promise<T>) => patiently(ask, ends.signal, tries, told)
  const part = (from: number, to: number) => patient(() => askPart(url, from, to, ends.signal))
  const [pdfjs, first] = await Promise.all([patient(load), part(0, FIRST)])
  // What of it is not coming ends every wait for it.
  let fail!: (e: unknown) => void
  const failed = new Promise<never>((_, reject) => { fail = reject })
  failed.catch(() => {})
  ends.signal.addEventListener('abort', () => fail(ends.signal.reason))
  const here = <T>(what: Promise<T>) => Promise.race([what, failed])
  const range = new pdfjs.PDFDataRangeTransport(first.total, first.bytes)
  range.requestDataRange = (from, to) => void part(from, to).then(({ bytes, whole }) => range.onDataRange(from, whole ? bytes.slice(from, to) : bytes), fail)
  const task = pdfjs.getDocument({
    ...(first.bytes.length === first.total ? { data: first.bytes } : { range }),
    // By itself it fetches the whole file behind the page he waits for.
    disableAutoFetch: first.total > AHEAD,
    // Before the first page it reads a few words of every one, each in a part of this size.
    rangeChunkSize: 16 * 1024,
    isEvalSupported: false,
    // Fonts a PDF names but does not carry, and the character maps of CJK text: bundled with the app
    // under /assets/ (vite.config.ts), in a folder named by pdf.js's version, so they are kept on
    // the device with the rest of the app and never go stale.
    standardFontDataUrl: `/assets/pdfjs-${pdfjs.version}/standard_fonts/`,
    cMapUrl: `/assets/pdfjs-${pdfjs.version}/cmaps/`,
    cMapPacked: true,
  })
  const close = () => { ends.abort(); void task.destroy() }
  gone?.addEventListener('abort', close)
  let sizes: PageSize[] = []
  const sizeOf = (page: Awaited<ReturnType<PDFDocumentProxy['getPage']>>) => { const { width, height } = page.getViewport({ scale: 1 }); return { width, height } }
  const doc = await here(task.promise).then(async (doc) => {
    sizes = Array<PageSize>(doc.numPages).fill(sizeOf(await here(doc.getPage(1))))
    if (first.bytes.length === first.total) for (let n = 2; n <= doc.numPages; n++) sizes[n - 1] = sizeOf(await here(doc.getPage(n)))
    return doc
  }).catch((e) => { close(); throw e })
  const draw = async (n: number, pixels: number, signal: AbortSignal) => {
    const page = await here(doc.getPage(n))
    signal.throwIfAborted()
    const size = sizeOf(page), was = sizes[n - 1]!
    if (was.width !== size.width || was.height !== size.height) {
      sizes = sizes.map((one, i) => (i === n - 1 ? size : one))
      sized?.(sizes)
    }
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
      try { await here(rendering.promise) } finally { signal.removeEventListener('abort', cancel) }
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
  keptFiles.keep(url)
  const said = new Map<number, Promise<PageWords>>()
  const words = (n: number) => {
    const known = said.get(n)
    if (known) return known
    const asked = here(doc.getPage(n)).then(async (page) => {
      const view = page.getViewport({ scale: 1 }), { items, styles } = await here(page.getTextContent())
      const pen = document.createElement('canvas').getContext('2d')!
      let text = ''
      const pieces = items.flatMap((one) => {
        if (!('str' in one)) return []
        const start = text.length
        text += one.str + (one.hasEOL ? ' ' : '')
        return one.str ? [{ one, start, at: pdfjs.Util.transform(view.transform, one.transform) as number[] }] : []
      })
      const boxes = (from: number, to: number) => pieces.flatMap(({ one, start, at }) => {
        const a = Math.max(from - start, 0), b = Math.min(to - start, one.str.length)
        if (a >= b) return []
        // How far along the piece a letter stands, by a font of its kind: the file gives only the whole piece's width.
        pen.font = `20px ${styles[one.fontName]?.fontFamily ?? 'sans-serif'}`
        const whole = pen.measureText(one.str).width || 1, share = (i: number) => pen.measureText(one.str.slice(0, i)).width / whole
        const [p, q] = one.dir === 'rtl' ? [1 - share(b), 1 - share(a)] : [share(a), share(b)]
        const unit = (x: number, y: number) => { const long = Math.hypot(x, y) || 1; return [x / long, y / long] as const }
        const [ux, uy] = unit(at[0]!, at[1]!), [vx, vy] = unit(at[2]!, at[3]!), high = Math.hypot(at[2]!, at[3]!)
        const corners = [p, q].flatMap((along) => [-0.25, 1].map((up) => [at[4]! + ux * one.width * along + vx * high * up, at[5]! + uy * one.width * along + vy * high * up] as const))
        const xs = corners.map(([x]) => x), ys = corners.map(([, y]) => y), left = Math.min(...xs), top = Math.min(...ys)
        return [{ left: left / view.width, top: top / view.height, width: (Math.max(...xs) - left) / view.width, height: (Math.max(...ys) - top) / view.height }]
      })
      return { text, boxes }
    })
    said.set(n, asked)
    asked.catch(() => said.delete(n))
    return asked
  }
  return { sizes, draw, words, close }
}

/** The pages the viewer asks for, drawn one after the other in that order and held for as long as it wants them. One wanted at
 *  another size stays as it is until it has been drawn anew. `told`: what there is of each; null, one that cannot be drawn. */
export function drawnPages(doc: PdfDoc, told: (pages: Record<number, string | null>) => void) {
  type Drawing = { n: number; pixels: number; job: AbortController; done: Promise<void>; src?: string | null }
  let all: Drawing[] = [], round = 0
  const keep = (wanted: (one: Drawing) => boolean) => {
    const were = all
    all = were.filter(wanted)
    for (const one of were) if (!all.includes(one)) one.job.abort()
    const pages: Record<number, string | null> = {}
    for (const { n, src } of all) if (src !== undefined) pages[n] = src ?? pages[n] ?? null
    told(pages)
  }
  const start = (n: number, pixels: number) => {
    const job = new AbortController()
    const came = (src: string | null) => {
      if (job.signal.aborted) return
      one.src = src
      keep((other) => !src || other.n !== n || other === one)
    }
    const one: Drawing = { n, pixels, job, done: doc.draw(n, pixels, job.signal).then(came, () => came(null)) }
    all.push(one)
    return one
  }
  return {
    async want(pages: { index: number; pixels: number }[]) {
      const mine = ++round
      keep(({ n, pixels, src }) => pages.some((page) => page.index + 1 === n && (src !== undefined || page.pixels === pixels)))
      for (const { index, pixels } of pages) {
        await (all.find((one) => one.n === index + 1 && one.pixels === pixels) ?? start(index + 1, pixels)).done
        if (mine !== round) return
      }
    },
  }
}
