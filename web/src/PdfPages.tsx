// A PDF shown in place: its pages one under another, drawn as they come into view (pdf.ts), with
// the page you are on and buttons to step a page up or down. A page opens in the app's one picture
// viewer (Lightbox), which zooms, pinches and steps through the pages as it does through pictures.
// The Workspace draws every PDF this way, a thread's file and a published document alike, in the
// browser and in the apps (whose web views show no PDF themselves).

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { NotLoaded } from './NotLoaded.tsx'
import { Icon } from './icons.tsx'
import { Lightbox, type Viewable } from './Media.tsx'
import { Coming, PageWaits } from './LoadingRows.tsx'
import { useWhenBack } from './hub-away.ts'
import type { ItemPlace } from './item-places.ts'
import { FindBar, useSteps, type Find } from './FindBar.tsx'
import { low, places } from './found-words.ts'
import { drawnPages, openPdf, type PageBox, type PageSize, type PdfDoc } from './pdf.ts'
import { listen } from './perf.ts'
import { motion } from './text.ts'

// A page that could not be drawn, for the viewer: a picture that will not load, so its name stands there.
const NONE = 'data:,'

/** The page at the top of the view, and how much of it is above that. */
type PageAt = { page: number; share: number }
function pageAt(el: HTMLElement): PageAt | undefined {
  if (el.scrollTop <= 0) return
  const top = el.getBoundingClientRect().top
  for (const page of el.querySelectorAll<HTMLElement>('[data-page]')) {
    const r = page.getBoundingClientRect()
    if (r.bottom > top) return { page: Number(page.dataset['page']), share: (top - r.top) / r.height }
  }
  return
}
function goTo(el: HTMLElement, { page, share }: PageAt) {
  const pages = el.querySelectorAll<HTMLElement>('[data-page]'), r = pages[Math.min(page, pages.length) - 1]?.getBoundingClientRect()
  const by = r?.height ? r.top - el.getBoundingClientRect().top + share * r.height : 0
  if (Math.abs(by) >= 1) el.scrollTop += by
}

function centre(el: HTMLElement, n: number) {
  const page = el.querySelector<HTMLElement>(`[data-page="${n}"]`)
  if (page) el.scrollTop += page.getBoundingClientRect().top - el.getBoundingClientRect().top + (page.clientHeight - el.clientHeight) / 2
  return page
}

const NOT_YET = { of: '', hits: [], read: 0 }
export function PdfPages({ file, url, name, download, place, find }: { file: string; url: string; name: string; download: string; place: ItemPlace; find: Find }) {
  // Keyed by immutable attachment. Renew the download link without tearing
  // down a loaded document or an enlarged page when the signature changes.
  const [source, setSource] = useState({ file, url })
  if (source.file !== file) setSource({ file, url })
  const [doc, setDoc] = useState<PdfDoc | null>(null)
  const [sizes, setSizes] = useState<PageSize[]>([])
  const [failed, setFailed] = useState(false)
  const [away, setAway] = useState(false)
  const [small, setSmall] = useState<Record<number, string>>({})
  const [big, setBig] = useState<Record<number, string | null>>({})
  const [viewer, setViewer] = useState<number | null>(null)
  const [at, setAt] = useState(1)
  const box = useRef<HTMLDivElement>(null)
  const returning = useRef<number | null>(null)
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => (setSource({ file, url }), setAttempt((n) => n + 1)), [file, url])
  useEffect(() => { if (failed) setSource((was) => (was.url === url ? was : { file, url })) }, [failed, file, url])
  useWhenBack(failed, retry)

  // The one shown stays until the next version of the file is open.
  const held = useRef<AbortController | null>(null)
  useEffect(() => () => held.current?.abort(), [])
  useEffect(() => {
    let live = true
    const gone = new AbortController()
    setFailed(false)
    openPdf(source.url, { told: (is) => live && setAway(is), gone: gone.signal, sized: (all) => held.current === gone && setSizes(all) }).then(
      (d) => {
        if (!live) return d.close()
        held.current?.abort()
        held.current = gone
        setSmall({})
        setBig({})
        setViewer(null)
        setAt((n) => Math.min(n, d.sizes.length))
        setSizes(d.sizes)
        setDoc(d)
      },
      () => live && setFailed(true),
    )
    return () => {
      live = false
      setAway(false)
      if (held.current !== gone) gone.abort()
    }
  }, [source, attempt])

  // Pages are drawn as they near the view, at the column's width on this screen's pixels.
  useEffect(() => {
    const el = box.current
    if (!doc || !el) return
    const jobs = new Map<number, AbortController>()
    // The page he looks at has the line to itself; its neighbours come after it.
    let begun = () => {}
    const sight = new Promise<void>((done) => { begun = done })
    const inSight = (page: Element) => { const r = page.getBoundingClientRect(), of = el.getBoundingClientRect(); return !of.height || (r.bottom > of.top && r.top < of.bottom) }
    const resize = new ResizeObserver(entries => {
      for (const e of entries) {
        const n = Number((e.target as HTMLElement).dataset['page'])
        if (!e.contentRect.width) continue
        jobs.get(n)?.abort()
        const job = new AbortController()
        jobs.set(n, job)
        const looked = inSight(e.target), drawn = () => doc.draw(n, e.contentRect.width * devicePixelRatio, job.signal).then(src => {
          if (!job.signal.aborted) setSmall(s => ({ ...s, [n]: src }))
        }, () => {})
        void (looked ? drawn().then(begun) : sight.then(() => job.signal.aborted ? undefined : drawn()))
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
    track()
    const unlisten = listen(el, 'scroll', track, { passive: true })
    return () => {
      seen.disconnect()
      resize.disconnect()
      for (const job of jobs.values()) job.abort()
      unlisten()
    }
  }, [doc])

  // His place, put back when the pages are drawn anew: opened again, turned, another size of page above, the next version.
  const mine = useRef(place.read<PageAt>('pdf')), set = useRef(-1)
  useLayoutEffect(() => {
    const el = box.current
    if (!doc || !el) return
    const put = () => {
      if (!mine.current) return
      goTo(el, mine.current)
      set.current = el.scrollTop
    }
    put()
    let width = el.clientWidth, height = el.clientHeight
    // Turned, or given its height: before that there is nothing to scroll.
    const turns = new ResizeObserver(() => { if (el.clientWidth) { width = el.clientWidth; height = el.clientHeight; put() } })
    turns.observe(el)
    const read = () => {
      if (el.scrollTop === set.current || el.clientWidth !== width) return
      set.current = el.scrollTop
      place.write('pdf', mine.current = pageAt(el))
    }
    const off = listen(el, 'scroll', read, { passive: true })
    // A move can be told of a frame late: what is kept is where the pages are as they go.
    return () => { if (el.clientHeight === height) read(); turns.disconnect(); off() }
  }, [doc, sizes, place])

  // The modal releases focus on unmount. Restore the page in the same commit
  // as the pager, before the reader is visible again.
  useLayoutEffect(() => {
    const n = returning.current
    if (viewer !== null || !box.current || !n) return
    returning.current = null
    centre(box.current, n)?.focus({ preventScroll: true })
  }, [viewer])

  // For the viewer, as it asks for them.
  const large = useMemo(() => doc && drawnPages(doc, setBig), [doc])
  useEffect(() => () => void large?.want([]), [large])

  // The words he looks for, page by page from the first: it counts on while he reads.
  const [found, setFound] = useState<{ of: string; hits: { page: number; boxes: PageBox[] }[]; read: number }>(NOT_YET)
  const { words, now, setWords, go: step } = useSteps(found.hits.length), sought = find.open ? low(words.trim()) : ''
  // What was found for other words is not shown for these.
  const { hits, read } = found.of === sought ? found : NOT_YET, hit = hits[now]
  useEffect(() => {
    setFound(NOT_YET)
    if (!doc || !sought) return
    let missed = 0, live = true, told = performance.now()
    void (async () => {
      const all: typeof hits = [], count = doc.sizes.length
      for (let n = 1; n <= count && live; n++) {
        let page = await doc.words(n).catch(() => null)
        // The line broke: again, and a page that never comes is not counted as read.
        for (let wait = 1000; !page && live && wait <= 4000; wait *= 2) { await new Promise((done) => setTimeout(done, wait)); page = await doc.words(n).catch(() => null) }
        if (!page) missed++
        if (page) for (const at of places(low(page.text), sought)) all.push({ page: n, boxes: page.boxes(at, at + sought.length) })
        if (!live || (n < count && all.length !== 1 && performance.now() - told < 100)) continue
        told = performance.now()
        setFound({ of: sought, hits: [...all], read: n - missed })
      }
    })()
    return () => { live = false }
  }, [doc, sought])
  const lookedAt = `${sought}/${now}`
  useEffect(() => {
    const el = box.current, page = hit && el?.querySelector(`[data-page="${hit.page}"]`)?.getBoundingClientRect(), at = hit?.boxes[0]
    if (el && page && at) el.scrollTop += page.top + (at.top + at.height / 2) * page.height - el.getBoundingClientRect().top - el.clientHeight / 2
  }, [Boolean(hit), lookedAt]) // eslint-disable-line react-hooks/exhaustive-deps

  const go = (n: number) => box.current?.querySelector(`[data-page="${n}"]`)?.scrollIntoView({ block: 'start', behavior: motion() })

  if (failed)
    return <NotLoaded retry={retry} actions={[{ label: 'Download', run: () => {}, href: url, download }]}>Couldn't show this PDF.</NotLoaded>
  if (!doc || !large)
    return (
      <div className="look-pdf">
        <PageWaits label="Opening the PDF" />
        {away && <Coming share={0} away />}
      </div>
    )
  const count = sizes.length
  const items: Viewable[] = sizes.map((s, i) => ({ url: big[i + 1] ?? small[i + 1] ?? (big[i + 1] === null ? NONE : ''), small: small[i + 1], name: `${name}, page ${i + 1} of ${count}`, width: s.width, height: s.height, file: { url, name: download } }))
  return (
    <div className="look-pdf pdf-view">
      {find.open && <FindBar words={words} onWords={setWords} now={now} many={hits.length} more={read < count} says={read < count ? `Page ${Math.max(1, read)} of ${count}` : undefined} go={step} close={find.close} />}
      <div className="pdf-pages" ref={box} data-keeps-place="" tabIndex={0} role="document" aria-label={name}>
        {sizes.map((s, i) => (
          <button key={i} type="button" className="pdf-page" data-page={i + 1} style={{ aspectRatio: `${s.width} / ${s.height}`, maxWidth: s.width * 2 }} onClick={() => setViewer(i)} aria-label={`Page ${i + 1} of ${count}: enlarge`}>
            {small[i + 1] && <img src={small[i + 1]} alt="" draggable={false} />}
            {hits.map((one, n) => one.page === i + 1 && one.boxes.map((b, k) => <i key={`${n}-${k}`} className="pdf-found" data-now={n === now || undefined} style={{ left: `${b.left * 100}%`, top: `${b.top * 100}%`, width: `${b.width * 100}%`, height: `${b.height * 100}%` }} />))}
          </button>
        ))}
      </div>
      {count > 1 && (
        <div className="pdf-pager" role="group" aria-label="Pages" data-key-repeat="">
          <button type="button" className="icon-button" disabled={at <= 1} onClick={() => go(at - 1)} aria-label="Previous page" title="Previous page">
            <Icon name="chevron" className="up" />
          </button>
          <span className="num" aria-live="polite">
            {at} / {count}
          </span>
          <button type="button" className="icon-button" disabled={at >= count} onClick={() => go(at + 1)} aria-label="Next page" title="Next page">
            <Icon name="chevron" className="down" />
          </button>
        </div>
      )}
      {viewer !== null && <Lightbox items={items} start={viewer} onWant={large.want} onClose={last => {
        // The selection is current even before the next page has been measured.
        returning.current = last === viewer ? null : last + 1
        if (returning.current !== null) setAt(returning.current)
        setViewer(null)
        void large.want([])
      }} />}
    </div>
  )
}
