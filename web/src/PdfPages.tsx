// A PDF shown in place: its pages one under another, drawn as they come into view (pdf.ts), with
// the page you are on and buttons to step a page up or down. A page opens in the app's one picture
// viewer (Lightbox), which zooms, pinches and steps through the pages as it does through pictures.
// The Workspace draws every PDF this way, a thread's file and a published document alike, in the
// browser and in the apps (whose web views show no PDF themselves).

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from './icons.tsx'
import { Lightbox, type Viewable } from './Media.tsx'
import { LoadingMark } from './LoadingRows.tsx'
import { onBack } from './hub-away.ts'
import { openPdf, type PdfDoc } from './pdf.ts'
import { listen } from './perf.ts'
import { motion } from './text.ts'

// A page not drawn yet, in the viewer: nothing, at the page's shape.
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='

function centre(el: HTMLElement, n: number) {
  const page = el.querySelector<HTMLElement>(`[data-page="${n}"]`)
  if (page) el.scrollTop += page.getBoundingClientRect().top - el.getBoundingClientRect().top + (page.clientHeight - el.clientHeight) / 2
  return page
}

export function PdfPages({ file, url, name, download, positions }: { file: string; url: string; name: string; download: string; positions: Map<string, number> }) {
  // Keyed by immutable attachment. Renew the download link without tearing
  // down a loaded document or an enlarged page when the signature changes.
  const [source, setSource] = useState(url)
  const [doc, setDoc] = useState<PdfDoc | null>(null)
  const [failed, setFailed] = useState(false)
  const [small, setSmall] = useState<Record<number, string>>({})
  const [big, setBig] = useState<Record<number, string>>({})
  const [viewer, setViewer] = useState<number | null>(null)
  const [view, setView] = useState<{ index: number; pixels: number } | null>(null)
  const [at, setAt] = useState(1)
  const box = useRef<HTMLDivElement>(null)
  const returning = useRef<number | null>(null)
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => (setSource(url), setAttempt((n) => n + 1)), [url])
  useEffect(() => { if (failed) setSource(url) }, [failed, url])
  useEffect(() => (failed ? onBack(retry) : undefined), [failed, retry])

  useEffect(() => {
    let live = true
    let opened: PdfDoc | null = null
    setDoc(null)
    setFailed(false)
    setSmall({})
    setBig({})
    setViewer(null)
    setView(null)
    setAt(1)
    openPdf(source).then(
      (d) => {
        opened = d
        if (live) setDoc(d)
        else d.close()
      },
      () => live && setFailed(true),
    )
    return () => {
      live = false
      opened?.close()
    }
  }, [source, attempt])

  // Pages are drawn as they near the view, at the column's width on this screen's pixels.
  useEffect(() => {
    const el = box.current
    if (!doc || !el) return
    const jobs = new Map<number, AbortController>()
    const resize = new ResizeObserver(entries => {
      for (const e of entries) {
        const n = Number((e.target as HTMLElement).dataset['page'])
        if (!e.contentRect.width) continue
        jobs.get(n)?.abort()
        const job = new AbortController()
        jobs.set(n, job)
        void doc.draw(n, e.contentRect.width * devicePixelRatio, job.signal).then(src => {
          if (!job.signal.aborted) setSmall(s => ({ ...s, [n]: src }))
        }, () => {})
      }
    })
    const seen = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) { resize.observe(e.target); continue }
          const n = Number((e.target as HTMLElement).dataset['page'])
          resize.unobserve(e.target)
          if (!jobs.has(n)) continue
          jobs.get(n)?.abort()
          jobs.delete(n)
          setSmall(({ [n]: _, ...rest }) => rest)
        }
      },
      { root: el, rootMargin: '600px 0px' },
    )
    for (const page of el.querySelectorAll('[data-page]')) seen.observe(page)
    // The page you are on: the one under the column's middle.
    const track = () => {
      const middle = el.getBoundingClientRect().top + el.clientHeight / 2
      for (const page of el.querySelectorAll<HTMLElement>('[data-page]')) {
        const r = page.getBoundingClientRect()
        if (r.bottom >= middle) return setAt(Number(page.dataset['page']))
      }
    }
    const resume = positions.get(file)
    if (resume && centre(el, resume)) setAt(resume)
    const unlisten = listen(el, 'scroll', track, { passive: true })
    return () => {
      seen.disconnect()
      resize.disconnect()
      for (const job of jobs.values()) job.abort()
      unlisten()
    }
  }, [doc, positions, file])

  useEffect(() => {
    if (doc) positions.set(file, at)
  }, [doc, positions, file, at])

  // The modal releases focus on unmount. Restore the page in the same commit
  // as the pager, before the reader is visible again.
  useLayoutEffect(() => {
    const n = returning.current
    if (viewer !== null || !box.current || !n) return
    returning.current = null
    centre(box.current, n)?.focus({ preventScroll: true })
  }, [viewer])

  // Fit and zoom each draw only the current page. Keep showing the previous resolution while drawing.
  useEffect(() => {
    if (!doc || !view) return
    const job = new AbortController()
    const n = view.index + 1
    setBig(s => s[n] ? s : {})
    void doc.draw(n, view.pixels, job.signal).then(src => {
      if (!job.signal.aborted) setBig({ [n]: src })
    }, () => {})
    return () => job.abort()
  }, [doc, view])

  const go = (n: number) => box.current?.querySelector(`[data-page="${n}"]`)?.scrollIntoView({ block: 'start', behavior: motion() })

  if (failed)
    return (
      <div className="look-nopdf">
        <Icon name="file" size={28} />
        <p role="status">This PDF could not be shown.</p>
        <button type="button" className="button medium" onClick={retry}>Retry</button>
        <a className="button medium" href={url} download={download}>
          Download {download}
        </a>
      </div>
    )
  if (!doc)
    return (
      <div className="look-pdf loading-inline">
        <LoadingMark size={40} label="Opening the PDF" />
      </div>
    )
  const count = doc.sizes.length
  const items: Viewable[] = doc.sizes.map((s, i) => ({ url: big[i + 1] ?? small[i + 1] ?? BLANK, name: `${name}, page ${i + 1} of ${count}`, width: s.width, height: s.height, file: { url, name: download } }))
  return (
    <div className="look-pdf pdf-view">
      <div className="pdf-pages" ref={box} role="document" aria-label={name}>
        {doc.sizes.map((s, i) => (
          <button key={i} type="button" className="pdf-page" data-page={i + 1} style={{ aspectRatio: `${s.width} / ${s.height}`, maxWidth: s.width * 2 }} onClick={() => setViewer(i)} aria-label={`Page ${i + 1} of ${count}: enlarge`}>
            {small[i + 1] && <img src={small[i + 1]} alt="" draggable={false} />}
          </button>
        ))}
      </div>
      {count > 1 && (
        <div className="pdf-pager" role="group" aria-label="Pages" data-key-repeat="">
          <button type="button" className="icon-button" disabled={at <= 1} onClick={() => go(at - 1)} aria-label="Previous page" title="Previous page">
            <Icon name="chevron" size={16} className="up" />
          </button>
          <span className="num" aria-live="polite">
            {at} / {count}
          </span>
          <button type="button" className="icon-button" disabled={at >= count} onClick={() => go(at + 1)} aria-label="Next page" title="Next page">
            <Icon name="chevron" size={16} className="down" />
          </button>
        </div>
      )}
      {viewer !== null && <Lightbox items={items} start={viewer} onSize={setView} onClose={last => {
        // The selection is current even before the next page has been measured.
        returning.current = last === viewer ? null : last + 1
        if (returning.current !== null) setAt(returning.current)
        setViewer(null)
        setView(null)
        setBig({})
      }} />}
    </div>
  )
}
