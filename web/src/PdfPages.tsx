// A PDF shown in place: its pages one under another, drawn as they come into view (pdf.ts), with
// the page you are on and buttons to step a page up or down. A page opens in the app's one picture
// viewer (Lightbox), which zooms, pinches and steps through the pages as it does through pictures.
// The Workspace draws every PDF this way, a thread's file and a published document alike, in the
// browser and in the apps (whose web views show no PDF themselves).

import { useEffect, useRef, useState } from 'react'
import { Icon } from './icons.tsx'
import { Lightbox, type Viewable } from './Media.tsx'
import { LoadingMark } from './components.tsx'
import { openPdf, type PdfDoc } from './pdf.ts'
import { listen } from './perf.ts'

// A page not drawn yet, in the viewer: nothing, at the page's shape.
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='

export function PdfPages({ url, name, download }: { url: string; name: string; download: string }) {
  const [doc, setDoc] = useState<PdfDoc | null>(null)
  const [failed, setFailed] = useState(false)
  const [small, setSmall] = useState<Record<number, string>>({})
  const [big, setBig] = useState<Record<number, string>>({})
  const [viewer, setViewer] = useState<number | null>(null)
  const [at, setAt] = useState(1)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let live = true
    let opened: PdfDoc | null = null
    setDoc(null)
    setFailed(false)
    setSmall({})
    setBig({})
    setAt(1)
    openPdf(url).then(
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
  }, [url])

  // Pages are drawn as they near the view, at the column's width on this screen's pixels.
  useEffect(() => {
    const el = box.current
    if (!doc || !el) return
    const pixels = () => el.clientWidth * Math.min(3, window.devicePixelRatio || 1)
    const seen = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue
          const n = Number((e.target as HTMLElement).dataset['page'])
          seen.unobserve(e.target)
          void doc.draw(n, pixels()).then((src) => setSmall((s) => ({ ...s, [n]: src })), () => {})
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
    const unlisten = listen(el, 'scroll', track, { passive: true })
    return () => {
      seen.disconnect()
      unlisten()
    }
  }, [doc])

  // Opened in the viewer: every page drawn for zooming into, in order from the one opened.
  useEffect(() => {
    if (!doc || viewer === null) return
    let live = true
    const pixels = Math.max(window.innerWidth, window.innerHeight) * Math.min(3, window.devicePixelRatio || 1) * 1.5
    const order = doc.sizes.map((_, i) => i + 1).sort((a, b) => Math.abs(a - (viewer + 1)) - Math.abs(b - (viewer + 1)))
    void (async () => {
      for (const n of order) {
        if (!live) return
        const src = await doc.draw(n, pixels).catch(() => null)
        if (src && live) setBig((s) => ({ ...s, [n]: src }))
      }
    })()
    return () => {
      live = false
    }
  }, [doc, viewer])

  const go = (n: number) => box.current?.querySelector(`[data-page="${n}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })

  if (failed)
    return (
      <div className="look-nopdf">
        <Icon name="file" size={28} />
        <p>This PDF could not be shown.</p>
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
        <div className="pdf-pager" role="group" aria-label="Pages">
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
      {viewer !== null && <Lightbox items={items} start={viewer} onClose={() => setViewer(null)} />}
    </div>
  )
}
