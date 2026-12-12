// What a message carries besides its text, laid out like Discord's: attachment mosaics with a
// lightbox, video and audio players, text-file previews, file cards, embeds (rich cards, link
// previews, video and gif embeds), forwards, stickers and polls.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type VideoHTMLAttributes } from 'react'
import { createPortal } from 'react-dom'
import type { Attachment, Embed, EmbedMedia, Poll, Snapshot, StickerItem } from './api.ts'
import { highlight } from './highlight.tsx'
import { openInWorkspace, openItemInWorkspace, showsInWorkspace } from './board-route.ts'
import { Icon } from './icons.tsx'
import { useModal } from './layers.ts'
import { Markdown, type MarkdownContext } from './markdown.tsx'
import { clock, leave, shortDate } from './text.ts'
import { native } from './native.ts'
import { useImageMenu } from './image-menu.tsx'
import { isPhone } from './viewport.ts'
import { installPinch } from './pinch.ts'
import { fromHub, PreviewInfo } from './preview-info.tsx'
import { listen } from './perf.ts'
import { onReconnect, useFailed } from './hub-away.ts'

const IS_VOICE = 1 << 13
const IS_SPOILER = 1 << 3
const SUPPRESS_EMBEDS = 1 << 2

export function bytes(n: number) {
  return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(2)} KB` : `${(n / 1048576).toFixed(2)} MB`
}

// "Today at 15:45", "Yesterday at 09:10", "24/11/2026 15:45": Discord's footer timestamps.
export function stamp(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const day = d.toDateString()
  if (day === new Date().toDateString()) return `Today at ${clock(iso)}`
  if (day === new Date(Date.now() - 86_400_000).toDateString()) return `Yesterday at ${clock(iso)}`
  return `${shortDate(d)} ${clock(iso)}`
}

const web = (url: unknown): string | undefined => (typeof url === 'string' && /^(https?:\/\/|\/)/i.test(url) ? url : undefined)
// Picture sources may also be inline images.
const pic = (url: unknown): string | undefined => web(url) ?? (typeof url === 'string' && /^data:image\/(png|jpe?g|gif|webp);/i.test(url) ? url : undefined)
const ext = (name: string) => /\.([a-z0-9]+)$/i.exec(name.split('?')[0]!)?.[1]?.toLowerCase() ?? ''
export const kindOf = (a: Attachment): 'image' | 'video' | 'audio' | 'text' | 'file' => {
  const type = a.content_type ?? ''
  const e = ext(a.filename)
  if (type.startsWith('image/') || /^(png|jpe?g|gif|webp|avif|bmp)$/.test(e)) return 'image'
  if (type.startsWith('video/') || /^(mp4|webm|mov|m4v)$/.test(e)) return 'video'
  if (type.startsWith('audio/') || /^(mp3|ogg|oga|opus|wav|m4a|flac|aac)$/.test(e)) return 'audio'
  if (a.size <= 100_000 && (type.startsWith('text/') || /json|javascript|typescript|xml|yaml|toml/.test(type) || TEXT_LANG[e] !== undefined)) return 'text'
  return 'file'
}
const TEXT_LANG: Record<string, string> = { txt: '', log: '', md: 'md', markdown: 'md', json: 'json', jsonl: 'json', ts: 'ts', tsx: 'tsx', js: 'js', jsx: 'jsx', mjs: 'js', cjs: 'js', py: 'py', rs: 'rust', go: 'go', sh: 'sh', bash: 'sh', zsh: 'sh', yml: 'yaml', yaml: 'yaml', toml: 'toml', ini: '', conf: '', cfg: '', csv: '', tsv: '', sql: 'sql', css: 'css', html: 'html', xml: 'xml', c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', java: 'java', kt: 'kotlin', rb: 'ruby', php: 'php', swift: 'swift', diff: 'diff', patch: 'diff', lua: 'lua', sol: 'solidity', env: '' }
export const isSpoiler = (a: Attachment) => a.filename.startsWith('SPOILER_') || ((a.flags ?? 0) & IS_SPOILER) !== 0 || Boolean(a.spoiler)

// --- lightbox

/** `alt`: the description the sender gave the picture (Discord's alt text). `file`: what Download
 *  saves when the picture is a view of a file (a PDF's page): the file itself, not the picture. */
export type Viewable = { url: string; name: string; alt?: string; size?: number; width?: number | null; height?: number | null; video?: boolean; file?: { url: string; name: string } }
/** Who posted what the viewer shows, and when: Discord's line at the viewer's top left. Forward is the message's own. */
export type Posted = { name: string; avatar?: ReactNode; at: string; forward?: () => void }

export function Lightbox({ items, start, onClose: closed, posted, onSize }: { items: Viewable[]; start: number; onClose: () => void; posted?: Posted; onSize?: (size: { index: number; pixels: number }) => void }) {
  const [index, setIndex] = useState(start)
  const layer = useRef<HTMLDivElement>(null)
  const onClose = () => leave(layer.current, closed, 130, true)
  const [zoom, setZoom] = useState<{ x: number; y: number; width: number; clientX: number; clientY: number } | null>(null)
  const picture = useRef<HTMLImageElement>(null)
  const touched = useRef(false)
  const tapped = useRef<{ t: number; x: number; y: number } | null>(null)
  const stage = useRef<HTMLDivElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const item = items[index] ?? items[0]!
  useLayoutEffect(() => {
    const box = stage.current
    if (!box || !onSize || !item.width || !item.height) return
    const ratio = item.width / item.height
    const observer = new ResizeObserver(() => {
      const width = zoom?.width ?? Math.min(box.clientWidth, box.clientHeight * ratio)
      if (width) onSize({ index, pixels: Math.ceil(width * devicePixelRatio) })
    })
    observer.observe(box)
    return () => observer.disconnect()
  }, [index, zoom, item.width, item.height, onSize])
  useLayoutEffect(() => {
    const img = picture.current
    if (img) img.src = item.url
    return () => img?.removeAttribute('src')
  }, [item.url])
  const step = (by: number) => setIndex((i) => (i + by + items.length) % items.length)
  const image = useImageMenu(item.video ? null : item)
  // The top layer while open: Esc closes, the arrows step, Tab stays inside, and focus goes
  // back to the picture's thumbnail afterwards.
  useModal(layer, () => onClose(), {
    key: (e) => {
      if (items.length < 2 || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
      step(e.key === 'ArrowLeft' ? -1 : 1)
      e.preventDefault()
      e.stopPropagation()
    },
  })
  useEffect(() => close.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions), [])
  useEffect(() => setZoom(null), [index])
  // Zoom keeps the clicked point under the pointer.
  useLayoutEffect(() => {
    const el = stage.current
    if (!el || !zoom) return
    const r = picture.current?.getBoundingClientRect()
    if (!r) return
    el.scrollLeft += r.left + zoom.x * r.width - zoom.clientX
    el.scrollTop += r.top + zoom.y * r.height - zoom.clientY
  }, [zoom])
  const magnify = (x?: number, y?: number) => {
    const r = picture.current?.getBoundingClientRect()
    if (!r) return
    const clientX = x ?? r.left + r.width / 2, clientY = y ?? r.top + r.height / 2
    setZoom(zoom ? null : { x: (clientX-r.left)/r.width, y: (clientY-r.top)/r.height, width: r.width * 2, clientX, clientY })
  }
  // Two fingers zoom the picture, not the page (pinch.ts); one moves it about once zoomed.
  const pinched = useRef<ReturnType<typeof installPinch> | null>(null)
  useEffect(() => {
    const box = layer.current
    if (!box || !window.matchMedia('(pointer: coarse)').matches) return
    const p = installPinch(box, () => picture.current, () => zoomed.current, listen)
    pinched.current = p
    return () => { p.stop(); pinched.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => pinched.current?.reset(), [index])
  // Phones: a vertical swipe throws the picture away; a short, slow one lets it spring back.
  const zoomed = useRef(false)
  zoomed.current = zoom !== null
  // A sideways swipe steps to the next or previous picture.
  const stepBy = useRef<((by: number) => void) | null>(null)
  stepBy.current = items.length > 1 ? step : null
  useEffect(() => {
    const box = layer.current
    if (!box || !isPhone()) return
    let start: { x: number; y: number } | null = null
    let dy = 0
    let dx = 0
    let sideways = false
    let still = false
    let fling = { y: 0, t: 0, v: 0 }
    const show = (y: number) => {
      const el = stage.current
      if (!el) return
      el.style.translate = y ? `0 ${y}px` : ''
      box.style.setProperty('--fade', String(1 - Math.min(1, Math.abs(y) / (window.innerHeight * 0.5)) * 0.8))
      box.style.setProperty('--fade-bar', String(1 - Math.min(1, Math.abs(y) / (window.innerHeight * 0.15))))
    }
    const reset = () => {
      delete box.dataset['drag']
      box.style.removeProperty('--fade')
      box.style.removeProperty('--fade-bar')
      if (stage.current) stage.current.style.translate = ''
    }
    const down = (e: TouchEvent) => {
      // Zoomed by a pinch (data-pinched, pinch.ts) a finger moves the picture, not throws it.
      const pinched = box.hasAttribute('data-pinched') || (window.visualViewport?.scale ?? 1) > 1.01
      if (e.touches.length !== 1 || zoomed.current || pinched || (e.target as Element).closest('.lightbox-bar, .lightbox-nav')) {
        if (start && dy) reset()
        return void (start = null)
      }
      start = { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY }
      fling = { y: start.y, t: Date.now(), v: 0 }
      dy = 0
      dx = 0
      sideways = false
    }
    const move = (e: TouchEvent) => {
      if (!start) return
      const x = e.touches[0]!.clientX - start.x
      const y = e.touches[0]!.clientY - start.y
      const now = Date.now()
      if (now > fling.t) fling = { y: e.touches[0]!.clientY, t: now, v: (e.touches[0]!.clientY - fling.y) / (now - fling.t) }
      if (sideways) {
        dx = x
        e.preventDefault()
        if (!still && stage.current) stage.current.style.translate = `${x}px 0`
        return
      }
      if (!dy) {
        if (Math.abs(x) > 10 && Math.abs(x) > Math.abs(y)) {
          if (!stepBy.current) return void (start = null)
          sideways = true
          dx = x
          still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
          if (!still) box.dataset['drag'] = ''
          return e.preventDefault()
        }
        if (Math.abs(y) < 10 || Math.abs(y) < Math.abs(x) * 1.5) return
        still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        if (!still) box.dataset['drag'] = ''
      }
      dy = y || 1
      e.preventDefault()
      if (!still) show(dy)
    }
    const up = () => {
      if (start && sideways) {
        start = null
        sideways = false
        delete box.dataset['drag']
        if (Math.abs(dx) > Math.min(80, window.innerWidth * 0.2)) stepBy.current?.(dx < 0 ? 1 : -1)
        if (stage.current) stage.current.style.translate = ''
        return
      }
      if (!start || !dy) return void (start = null)
      start = null
      const speed = Date.now() - fling.t < 100 ? fling.v : 0
      const done = Math.abs(dy) > window.innerHeight * 0.25 || (Math.abs(speed) > 0.5 && Math.sign(speed) === Math.sign(dy))
      delete box.dataset['drag']
      if (!done) return reset()
      if (!still) show(Math.sign(dy) * window.innerHeight)
      onClose()
    }
    const offDown = listen(box, 'touchstart', down, { passive: true })
    const offMove = listen(box, 'touchmove', move, { passive: false })
    const offUp = listen(box, 'touchend', up)
    box.addEventListener('touchcancel', up)
    return () => {
      offDown()
      offMove()
      offUp()
      box.removeEventListener('touchcancel', up)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation()
  return <>{createPortal(
    <div ref={layer} className="lightbox" role="dialog" aria-modal="true" aria-label={item.name} onClick={onClose}>
      <div className="lightbox-bar" onClick={stop}>
        {posted && (
          <span className="lightbox-by desk-only">
            {posted.avatar}
            <span className="lightbox-author">{posted.name}</span>
            <time className="num" dateTime={new Date(posted.at).toISOString()}>{stamp(posted.at)}</time>
          </span>
        )}
        <span className="lightbox-name">{item.name}</span>
        <span className="lightbox-meta num">
          {items.length > 1 && `${index + 1} of ${items.length}`}
          {items.length > 1 && item.size != null && ' · '}
          {item.size != null && bytes(item.size)}
        </span>
        {!item.video && <button className="viewer-action" onClick={() => magnify()}>{zoom ? 'Fit' : 'Zoom in'}</button>}
        {posted?.forward && (
          <button className="viewer-action desk-only" onClick={() => { const forward = posted.forward!; closed(); forward() }} aria-label="Forward" title="Forward">
            <Icon name="forward" size={22} /> Forward
          </button>
        )}
        <a className="viewer-action" href={item.file?.url ?? item.url} download={item.file?.name ?? item.name} aria-label="Download" title="Download">
          <Icon name="download" size={22} /> Download
        </a>
        {posted && (
          <a className="viewer-action desk-only" href={item.url} target="_blank" rel="noreferrer noopener" aria-label="Open in browser" title="Open in browser">
            <Icon name="external" size={22} /> Open in browser
          </a>
        )}
        <button ref={close} className="icon-button" onClick={onClose} aria-label="Close" title="Close (Esc)">
          <Icon name="close" size={24} />
        </button>
      </div>
      <div ref={stage} className={`lightbox-stage${zoom ? ' zoomed' : ''}`}>
        {item.video ? (
          <video key={item.url} src={item.url} controls autoPlay onClick={stop} />
        ) : (
          <img
            key={item.url}
            ref={picture}
            style={zoom ? { width: zoom.width, height: 'auto' } : undefined}
            alt={item.alt || item.name}
            {...image.press}
            onPointerDown={(e) => ((touched.current = e.pointerType === 'touch'), (image.press['onPointerDown'] as (e: React.PointerEvent<HTMLElement>) => void | undefined)?.(e))}
            onClick={(e) => {
              e.stopPropagation()
              // A finger zooms with a second tap at the same place; one tap leaves the picture be.
              if (touched.current) {
                const now = performance.now(), last = tapped.current
                tapped.current = last && now - last.t < 350 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 40 ? null : { t: now, x: e.clientX, y: e.clientY }
                if (tapped.current) return
              }
              magnify(e.clientX, e.clientY)
            }}
          />
        )}
      </div>
      {items.length > 1 && (
        <>
          <button className="lightbox-nav prev" onClick={(e) => (stop(e), step(-1))} aria-label="Previous" title="Previous">
            <Icon name="back" size={24} />
          </button>
          <button className="lightbox-nav next" onClick={(e) => (stop(e), step(1))} aria-label="Next" title="Next">
            <Icon name="chevron" size={24} />
          </button>
        </>
      )}
    </div>,
    document.body,
  )}{image.menu}</>
}

// --- images

// Message images ask the hub for a copy about as wide as they show: an original photo
// decodes to tens of megabytes. The lightbox still opens the original.
export function previewUrl(url: string, width: number | null | undefined, shownWidth: number) {
  const want = Math.min(1920, Math.ceil(shownWidth * (window.devicePixelRatio || 1)))
  if (!url.startsWith('/attachments/') || (width && width <= want)) return url
  return `${url}${url.includes('?') ? '&' : '?'}width=${want}`
}

// A picture not yet loaded is marked until it is, so the stylesheet can fade it in. One already
// there (from the cache) is never marked: it is simply shown.
function fadeIn(img: HTMLImageElement | null) {
  // Before visibility and sizing run, a sourceless img reports complete. Hide it from
  // its first paint so setting src cannot start a backwards transition from opaque.
  if (!img || (img.hasAttribute('src') && img.complete) || 'loading' in img.dataset) return
  img.dataset['loading'] = ''
  const done = () => delete img.dataset['loading']
  img.addEventListener('load', done, { once: true })
  img.addEventListener('error', done, { once: true })
}

// Keep the element (its place, focus and accessible name), not the decoder or decoded bitmap.
const visibility = new WeakMap<Element, (visible: boolean) => void>()
let observer: IntersectionObserver | undefined
function watch(el: Element, change: (visible: boolean) => void) {
  observer ??= new IntersectionObserver(entries => {
    for (const e of entries) visibility.get(e.target)?.(e.isIntersecting)
  })
  visibility.set(el, change)
  observer.observe(el)
  return () => {
    visibility.delete(el)
    observer?.unobserve(el)
  }
}

export function InlineVideo({ src, poster, autoPlay, ...props }: VideoHTMLAttributes<HTMLVideoElement>) {
  // Even metadata can allocate an entire hardware decoder. A visible, unplayed recording
  // needs only the hub's cached still; the native controls load the stream on play.
  if (!autoPlay && src?.startsWith('/attachments/')) {
    const file = src.split('#')[0]!
    poster ??= `${file}${file.includes('?') ? '&' : '?'}poster=1`
    props.preload = 'none'
  }
  const ref = useRef<HTMLVideoElement>(null)
  useLayoutEffect(() => {
    const video = ref.current!
    let position = 0
    let started = false
    const release = () => {
      if (!video.hasAttribute('src')) return
      position = video.currentTime
      // A recording with no dimensions from the hub acquired its shape from metadata.
      if (video.videoWidth && !video.style.aspectRatio) {
        video.width = video.videoWidth
        video.height = video.videoHeight
      }
      video.pause()
      video.removeAttribute('src')
      video.removeAttribute('poster')
      video.load()
    }
    const unwatch = watch(video, visible => {
      if (!visible) return release()
      if (!src || video.hasAttribute('src')) return
      if (poster) video.poster = poster
      video.autoplay = !!autoPlay && (!started || video.loop)
      video.src = src
      if (position && !video.loop) video.currentTime = position
      started = true
    })
    // A video that would not load while the hub was away loads again once it is back.
    const again = onReconnect(() => {
      if (!video.hasAttribute('src')) return
      if (video.error) {
        video.preload = 'metadata'
        video.load()
      } else if (poster && !video.readyState) {
        video.removeAttribute('poster')
        video.poster = poster
      }
    })
    return () => { again(); unwatch(); release() }
  }, [src, poster, autoPlay])
  return <video ref={ref} {...props} />
}

export function Thumbnail({ url, width, alt, style, onLoad, onError, intrinsic }: {
  url: string; width?: number | null; alt: string; style?: CSSProperties; intrinsic?: boolean
  onLoad?: React.ReactEventHandler<HTMLImageElement>; onError?: () => void
}) {
  const ref = useRef<HTMLImageElement>(null)
  useLayoutEffect(() => {
    const img = ref.current!
    fadeIn(img)
    if (intrinsic) return
    const resize = new ResizeObserver(() => {
      const w = img.clientWidth
      if (!w) return
      const src = previewUrl(url, width, w)
      if (img.getAttribute('src') !== src) {
        img.src = src
        fadeIn(img)
      }
    })
    const unwatch = watch(img, visible => {
      if (visible) resize.observe(img)
      else {
        resize.disconnect()
        img.removeAttribute('src')
      }
    })
    return () => { resize.disconnect(); unwatch() }
  }, [url, width, intrinsic])
  // Unknown single-image sizes need an intrinsic size before they have a box to observe.
  return <img ref={ref} src={intrinsic ? previewUrl(url, width, 550) : undefined} alt={alt} style={style} decoding="async" loading="lazy" onLoad={onLoad} onError={onError} />
}

function MediaCell({ item, spoiler, onOpen, fit, onWorkspace }: { item: Viewable; spoiler?: boolean; onOpen: () => void; fit?: { maxW: number; maxH: number }; onWorkspace?: () => void }) {
  const [shown, setShown] = useState(!spoiler)
  const [failed, setFailed] = useFailed()
  // A lone image keeps its shape inside Discord's box; known sizes reserve the space.
  let style: CSSProperties | undefined
  if (fit && item.width && item.height) {
    const scale = Math.min(1, fit.maxW / item.width, fit.maxH / item.height)
    style = { width: Math.round(item.width * scale), aspectRatio: `${item.width} / ${item.height}` }
  }
  // A mosaic cell has a fixed shape. A picture smaller than its cell keeps its own size,
  // centred: stretching a small screenshot to fill the cell only blurs it.
  const [loaded, setLoaded] = useState<{ width: number; height: number } | null>(null)
  const own = item.width && item.height ? { width: item.width, height: item.height } : loaded
  const cap: CSSProperties | undefined = !fit && own ? { maxWidth: own.width, maxHeight: own.height } : undefined
  const image = useImageMenu(shown && !item.video ? item : null)
  if (failed)
    return (
      <a className="media-cell failed" href={item.url} target="_blank" rel="noreferrer noopener" style={style} title={item.name}>
        <Icon name="image" size={28} />
        <span>{item.name}</span>
      </a>
    )
  return (
    <div className={`media-cell${fit ? ' single' : ''}${shown ? '' : ' spoiler'}`} style={style}>
      <button className="media-open" onClick={() => (shown ? onOpen() : setShown(true))} aria-label={shown ? `Open ${item.name}` : 'Show spoiler'} {...image.press}>
        {item.video ? <InlineVideo src={`${item.url}#t=0.1`} muted playsInline preload="metadata" /> : <Thumbnail url={item.url} width={item.width} intrinsic={!!fit && !style} alt={item.alt || item.name} style={cap} onLoad={fit || own ? undefined : (e) => setLoaded({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })} onError={() => setFailed(true)} />}
        {item.video && shown && (
          <span className="media-play">
            <Icon name="play" size={20} />
          </span>
        )}
      </button>
      {!shown && <span className="spoiler-pill">Spoiler</span>}
      {shown && onWorkspace && <WorkspaceButton run={onWorkspace} />}
      {image.menu}
    </div>
  )
}

// Discord's mosaic: 1 large; 2 side by side; 3 = one large and two stacked; 4 = 2×2;
// more fill rows of three, any remainder (one or two) on top.
function rowsFor(n: number): number[] {
  if (n <= 2) return [n]
  if (n === 4) return [2, 2]
  const out = n % 3 ? [n % 3] : []
  for (let i = 0; i < Math.floor(n / 3); i++) out.push(3)
  return out
}

export function Mosaic({ items, spoilers, onOpen, single = { maxW: 550, maxH: 350 }, onWorkspace }: { items: Viewable[]; spoilers: boolean[]; onOpen: (index: number) => void; single?: { maxW: number; maxH: number }; /** "Open in Workspace" on the pictures that can. */ onWorkspace?: (index: number) => (() => void) | undefined }) {
  if (items.length === 1) return <MediaCell item={items[0]!} spoiler={spoilers[0]} onOpen={() => onOpen(0)} fit={single} onWorkspace={onWorkspace?.(0)} />
  const cell = (i: number) => <MediaCell key={`${i}-${items[i]!.url}`} item={items[i]!} spoiler={spoilers[i]} onOpen={() => onOpen(i)} onWorkspace={onWorkspace?.(i)} />
  if (items.length === 3)
    return (
      <div className="mosaic mosaic-3">
        {cell(0)}
        <div className="mosaic-stack">
          {cell(1)}
          {cell(2)}
        </div>
      </div>
    )
  let at = 0
  return (
    <div className="mosaic">
      {rowsFor(items.length).map((count, r) => {
        const start = at
        at += count
        return (
          <div key={r} className={`mosaic-row cols-${count}${items.length === 2 ? ' pair' : ''}`}>
            {Array.from({ length: count }, (_, i) => cell(start + i))}
          </div>
        )
      })}
    </div>
  )
}

// --- files

// "Open in Workspace": the file in the Workspace popover beside the chat (WorkspacePopover.tsx).
function WorkspaceButton({ run, size = 20 }: { run: () => void; size?: number }) {
  return (
    <button className="icon-button open-in-workspace" onClick={run} aria-label="Open in Workspace" title="Open in Workspace">
      <Icon name="sidebar" size={size} />
    </button>
  )
}
const workspaceRun = (a: Attachment) => (showsInWorkspace(a.filename, a.content_type) ? () => openInWorkspace(a.id) : undefined)

export function FileGlyph({ kind }: { kind: string }) {
  return (
    <span className={`file-glyph ${kind}`} aria-hidden="true">
      <svg width="30" height="40" viewBox="0 0 24 32" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinejoin="round">
        <path d="M2.5 1.5h12l7 7v22h-19z" vectorEffect="non-scaling-stroke" />
        <path d="M14.5 1.5v7h7" vectorEffect="non-scaling-stroke" />
      </svg>
    </span>
  )
}

// Where the agent asked him to look at something it published: a file's row, with Open in its place.
// Nothing opens by itself; Open shows the version the card names in the thread's Workspace.
export function WorkspaceCard({ threadId, item, v, kind, title }: { threadId: string; item: string; v: number; kind: 'html' | 'doc'; title: string }) {
  const open = () => openItemInWorkspace(threadId, item, v)
  return (
    <div className="file-box ws-card">
      <div className="file-row">
        <FileGlyph kind={kind === 'html' ? 'page' : 'file'} />
        <div className="file-meta">
          <button className="file-link" onClick={open} title={title}>
            {title}
          </button>
          <span className="file-bytes num">
            {kind === 'html' ? 'Page' : 'Document'} in the Workspace{v > 1 ? ` · version ${v}` : ''}
          </span>
        </div>
        <button className="button ws-card-open" onClick={open}>
          Open
        </button>
      </div>
    </div>
  )
}

// A file the Workspace can show (a PDF, a table, Markdown) opens there when its name is chosen, in
// this thread; any other file's name is its link. Download stays beside it either way.
function FileRow({ a, kind = 'file', children }: { a: Attachment; kind?: string; children?: ReactNode }) {
  const shown = workspaceRun(a)
  return (
    <div className="file-row">
      <FileGlyph kind={kind} />
      <div className="file-meta">
        {shown ? (
          <button type="button" className="file-link" onClick={shown} title={a.filename}>
            {a.filename}
          </button>
        ) : (
          <a className="file-link" href={a.url} target="_blank" rel="noreferrer noopener" title={a.filename}>
            {a.filename}
          </a>
        )}
        <span className="file-bytes num">{bytes(a.size)}</span>
      </div>
      {children}
      {shown && <WorkspaceButton run={shown} />}
      <a className="file-download" href={a.url} download={a.filename} aria-label={`Download ${a.filename}`} title="Download">
        <Icon name="download" size={20} />
      </a>
    </div>
  )
}

function AudioAttachment({ a }: { a: Attachment }) {
  return (
    <div className="file-box audio">
      <FileRow a={a} kind="audio" />
      <audio src={a.url} controls preload="none" />
    </div>
  )
}

const PREVIEW_LINES = 6
const NO_CTX: MarkdownContext = { userName: () => null, channelName: () => null }

// Markdown files show rendered (React elements, so HTML in the file stays text), with a switch to the source.
function TextAttachment({ a, ctx = NO_CTX }: { a: Attachment; ctx?: MarkdownContext }) {
  const [text, setText] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)
  const [source, setSource] = useState(false)
  const [clipped, setClipped] = useState(false)
  const rendered = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let live = true
    fetch(a.url, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((t) => live && setText(t.replace(/\r\n/g, '\n').replace(/\n$/, '')))
      .catch(() => live && setFailed(true))
    return () => {
      live = false
    }
  }, [a.url])
  const lang = TEXT_LANG[ext(a.filename)] ?? ''
  const md = lang === 'md' && !source && text !== null
  // Measured again whenever the box or what it holds changes size: a narrower window, a code block unfolded.
  useLayoutEffect(() => {
    const el = rendered.current
    if (!md || open || !el) return
    const measure = () => setClipped(el.scrollHeight > el.clientHeight + 1)
    measure()
    const watch = new ResizeObserver(measure)
    for (const box of [el, ...el.children]) watch.observe(box)
    return () => watch.disconnect()
  }, [md, open, text])
  if (failed)
    return (
      <div className="file-box">
        <FileRow a={a} />
      </div>
    )
  const lines = text === null ? [] : text.split('\n')
  const more = md ? clipped : lines.length > PREVIEW_LINES
  const shown = open || !more ? lines : lines.slice(0, PREVIEW_LINES)
  return (
    <div className={`text-file${open ? ' open' : ''}${lang === 'md' ? ' markdown-file' : ''}`}>
      {md ? (
        <div className={`text-file-body text-file-markdown${more && !open ? ' clipped' : ''}`} ref={rendered}>
          <Markdown text={text} ctx={ctx} />
        </div>
      ) : (
        <pre className="text-file-body" style={text === null ? { minHeight: PREVIEW_LINES * 16 + 32 } : undefined}>
          <code>{text === null ? null : highlight(lang, shown.join('\n'))}</code>
        </pre>
      )}
      <div className="text-file-foot">
        {more && (
          <button className="icon-button text-file-toggle" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={open ? 'Collapse' : 'Expand'} title={open ? 'Collapse' : `Expand (${lines.length} lines)`}>
            <Icon name="down" size={18} />
          </button>
        )}
        <span className="text-file-meta">
          <span className="text-file-name">{a.filename}</span>
          <span className="file-bytes num">
            {bytes(a.size)}
            {text !== null && ` · ${lines.length} ${lines.length === 1 ? 'line' : 'lines'}`}
          </span>
        </span>
        {lang === 'md' && text !== null && (
          <button className="icon-button" onClick={() => setSource(!source)} aria-pressed={source} aria-label={source ? 'View formatted' : 'View source'} title={source ? 'View formatted' : 'View source'}>
            <Icon name={source ? 'eye' : 'code'} size={24} />
          </button>
        )}
        {workspaceRun(a) && <WorkspaceButton run={workspaceRun(a)!} size={24} />}
        <a className="icon-button" href={a.url} target="_blank" rel="noreferrer noopener" aria-label="View whole file" title="View whole file">
          <Icon name="external" size={24} />
        </a>
        <a className="icon-button" href={a.url} download={a.filename} aria-label={`Download ${a.filename}`} title="Download">
          <Icon name="download" size={24} />
        </a>
      </div>
    </div>
  )
}

function VideoAttachment({ a, onOpen }: { a: Attachment; onOpen: () => void }) {
  const [shown, setShown] = useState(!isSpoiler(a))
  const style: CSSProperties | undefined = a.width && a.height ? { width: Math.round(a.width * Math.min(1, 550 / a.width, 350 / a.height)), aspectRatio: `${a.width} / ${a.height}` } : undefined
  return (
    <div className={`video-attachment${shown ? '' : ' spoiler'}`} style={style}>
      {/* #t=0.1 asks for the first frame as the poster. */}
      <InlineVideo src={`${a.url}#t=0.1`} controls={shown} preload="metadata" playsInline />
      {shown ? (
        <button className="video-expand icon-button" onClick={onOpen} aria-label="Open full screen" title="Open in viewer">
          <Icon name="external" size={16} />
        </button>
      ) : (
        <button className="spoiler-cover" onClick={() => setShown(true)} aria-label="Show spoiler">
          <span className="spoiler-pill">Spoiler</span>
        </button>
      )}
    </div>
  )
}

// A file Discord deleted before the hub could copy it: its name, kind and size, never a load.
function MissingFile({ a }: { a: Attachment }) {
  const kind = kindOf(a)
  const what = kind === 'image' ? 'Image' : kind === 'video' ? 'Video' : kind === 'audio' ? (a.waveform ? 'Voice message' : 'Audio') : 'File'
  return (
    <div className="missing-file" title={`${a.filename} was deleted from Discord before the hub copied it`}>
      <Icon name="file" size={20} />
      <span className="missing-name">{a.filename}</span>
      <span className="missing-note">
        {what} no longer available{a.size ? ` · ${bytes(a.size)}` : ''}
      </span>
    </div>
  )
}

export function Attachments({ attachments: all, flags, voice: Voice, ctx, single, posted }: { attachments: Attachment[]; flags?: number; voice?: (a: Attachment) => ReactNode; ctx?: MarkdownContext; /** The box a lone picture fits, where the chat's is too large (a popout). */ single?: { maxW: number; maxH: number }; /** In a chat row: who posted these and when, for the viewer. */ posted?: Posted }) {
  const [view, setView] = useState<{ items: Viewable[]; index: number } | null>(null)
  if (!all.length) return null
  const gone = all.filter((a) => a.missing || !a.url)
  const attachments = all.filter((a) => !(a.missing || !a.url))
  if (!attachments.length)
    return (
      <div className="attachments">
        {gone.map((a) => (
          <MissingFile key={a.id} a={a} />
        ))}
      </div>
    )
  const voice = ((flags ?? 0) & IS_VOICE) !== 0
  const kinds = attachments.map(kindOf)
  // Pictures and videos share Discord's mosaic in upload order; a lone video keeps its player.
  const media = attachments.filter((_, i) => kinds[i] === 'image' || kinds[i] === 'video')
  const gallery = media.map((a): Viewable => ({ url: a.url, name: a.filename, alt: a.description, size: a.size, width: a.width, height: a.height, video: kindOf(a) === 'video' }))
  const lone = media.length === 1 && gallery[0]!.video ? media[0]! : null
  return (
    <div className="attachments">
      {lone ? <VideoAttachment a={lone} onOpen={() => setView({ items: gallery, index: 0 })} /> : media.length > 0 && <Mosaic items={gallery} spoilers={media.map(isSpoiler)} onOpen={(index) => setView({ items: gallery, index })} onWorkspace={(index) => workspaceRun(media[index]!)} {...(single && { single })} />}
      {attachments.map((a, i) => {
        const kind = kinds[i]
        if (kind === 'audio') return voice && Voice ? <div key={a.id}>{Voice(a)}</div> : <AudioAttachment key={a.id} a={a} />
        if (kind === 'text') return <TextAttachment key={a.id} a={a} ctx={ctx} />
        if (kind === 'file')
          return (
            <div key={a.id} className="file-box">
              <FileRow a={a} />
            </div>
          )
        return null
      })}
      {gone.map((a) => (
        <MissingFile key={a.id} a={a} />
      ))}
      {view && <Lightbox items={view.items} start={view.index} onClose={() => setView(null)} posted={posted} />}
    </div>
  )
}

// A Components V2 media gallery where the message places it. One picture shows up to 600
// wide, as Discord shows a one-item gallery; several share Discord's mosaic. `missing`: the
// attachment Discord deleted before the hub copied it.
export type GalleryItem = Viewable & { spoiler?: boolean; missing?: Attachment }

export function Gallery({ items }: { items: GalleryItem[] }) {
  const [view, setView] = useState<number | null>(null)
  const live = items.filter((i) => !i.missing)
  const lone = live.length === 1 && live[0]!.video ? live[0]! : null
  return (
    <div className="gallery">
      {lone ? (
        <VideoAttachment a={{ id: lone.url, filename: lone.name, size: lone.size ?? 0, url: lone.url, proxy_url: lone.url, width: lone.width, height: lone.height, spoiler: lone.spoiler }} onOpen={() => setView(0)} />
      ) : (
        live.length > 0 && <Mosaic items={live} spoilers={live.map((i) => Boolean(i.spoiler))} onOpen={setView} single={{ maxW: 600, maxH: 350 }} />
      )}
      {items.map((i, n) => i.missing && <MissingFile key={n} a={i.missing} />)}
      {view !== null && <Lightbox items={live} start={view} onClose={() => setView(null)} />}
    </div>
  )
}

// --- embeds

const media = (m?: EmbedMedia) => pic(m?.proxy_url) ?? pic(m?.url)
const hex = (color?: number) => (color == null ? undefined : `#${color.toString(16).padStart(6, '0')}`)
// Sites Discord plays in place; anything else opens in a new tab.
const PLAYABLE = /^https:\/\/(www\.)?(youtube(-nocookie)?\.com\/embed\/|player\.vimeo\.com\/|player\.twitch\.tv\/|clips\.twitch\.tv\/embed|open\.spotify\.com\/embed|w\.soundcloud\.com\/player)/i
const FILE_VIDEO = /\.(mp4|webm|mov|m4v)(\?|#|$)/i

// Inline fields share a row, three at most (two beside a thumbnail); others take the row.
function fieldColumns(fields: NonNullable<Embed['fields']>, thumb: boolean): string[] {
  const max = thumb ? 2 : 3
  const rows: number[][] = []
  fields.forEach((f, i) => {
    const row = rows.at(-1)
    if (f.inline && row && fields[row[0]!]!.inline && row.length < max) row.push(i)
    else rows.push([i])
  })
  const out: string[] = []
  for (const row of rows) {
    const span = 12 / row.length
    row.forEach((i, k) => (out[i] = fields[i]!.inline ? `${1 + k * span} / ${1 + (k + 1) * span}` : '1 / 13'))
  }
  return out
}

function EmbedVideo({ e, onOpen }: { e: Embed; onOpen: () => void }) {
  const [playing, setPlaying] = useState(false)
  const src = media(e.video)!
  const raw = web(e.video?.url) ?? src
  const poster = media(e.thumbnail)
  const w = e.video?.width ?? e.thumbnail?.width
  const h = e.video?.height ?? e.thumbnail?.height
  const style: CSSProperties = { aspectRatio: w && h ? `${w} / ${h}` : '16 / 9' }
  // The app loads no outside pages: players open in the browser instead.
  const iframe = PLAYABLE.test(raw) && !native
  if (playing)
    return (
      <div className="embed-video playing" style={style}>
        {iframe ? (
          <iframe src={`${raw}${raw.includes('?') ? '&' : '?'}autoplay=1&auto_play=1`} title={e.title ?? 'Video'} allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen />
        ) : (
          <InlineVideo src={src} controls autoPlay playsInline />
        )}
      </div>
    )
  const page = web(e.url) ?? raw
  return (
    <div className="embed-video" style={style}>
      {poster ? <img src={poster} alt="" loading="lazy" onClick={onOpen} /> : <span className="embed-video-blank" />}
      <div className="embed-video-actions">
        {iframe || FILE_VIDEO.test(src) || !poster ? (
          <button onClick={() => setPlaying(true)} aria-label="Play" title="Play">
            <Icon name="play" size={20} />
          </button>
        ) : null}
        <a href={page} target="_blank" rel="noreferrer noopener" aria-label="Open in browser" title="Open in browser">
          <Icon name="external" size={18} />
        </a>
      </div>
    </div>
  )
}

type Group = { embed: Embed; images: EmbedMedia[] }

// A thumbnail's box within 80×80, known before it loads.
function fit80(m?: EmbedMedia) {
  if (!m?.width || !m.height) return {}
  const scale = Math.min(1, 80 / m.width, 80 / m.height)
  return { width: Math.round(m.width * scale), height: Math.round(m.height * scale) }
}

// Embeds sharing a URL that only add an image are one embed with an image grid, as on Discord.
function group(embeds: Embed[]): Group[] {
  const out: Group[] = []
  for (const e of embeds) {
    const last = out.at(-1)
    if (last && e.url && last.embed.url === e.url && e.image && !e.title && !e.description && !e.fields?.length) last.images.push(e.image)
    else out.push({ embed: e, images: e.image ? [e.image] : [] })
  }
  return out
}

function EmbedCard({ g, ctx, open }: { g: Group; ctx: MarkdownContext; open: (items: Viewable[], index: number) => void }) {
  const e = g.embed
  const video = e.type === 'video' && media(e.video) ? e.video : undefined
  const thumbUrl = media(e.thumbnail)
  // A wide link-preview picture shows large; a small one sits on the right.
  const bigThumb = !video && !g.images.length && thumbUrl && (e.type === 'article' || e.type === 'link') && (e.thumbnail?.width ?? 0) >= 400
  const thumb = !video && !bigThumb ? thumbUrl : undefined
  const images: Viewable[] = (bigThumb ? [e.thumbnail!] : g.images).map((m) => ({ url: media(m)!, name: e.title ?? 'Image', width: m.width, height: m.height })).filter((v) => v.url)
  const cols = e.fields?.length ? fieldColumns(e.fields, Boolean(thumb)) : []
  const title = e.title && (web(e.url) ? <a href={web(e.url)} target="_blank" rel="noreferrer noopener">{e.title}</a> : e.title)
  const author = e.author?.name && (web(e.author.url) ? <a href={web(e.author.url)} target="_blank" rel="noreferrer noopener">{e.author.name}</a> : e.author.name)
  const authorIcon = pic(e.author?.proxy_icon_url) ?? pic(e.author?.icon_url)
  const footerIcon = pic(e.footer?.proxy_icon_url) ?? pic(e.footer?.icon_url)
  const when = e.timestamp ? stamp(e.timestamp) : ''
  // One picture of known size sets the card's width, as on Discord (a 400 wide picture in a
  // 432 card): the text wraps to it.
  const one = !video && images.length === 1 ? images[0]! : null
  const hug = one?.width && one.height ? Math.round(one.width * Math.min(1, 400 / one.width, 300 / one.height)) : 0
  // A link's preview: made by the hub (its picture is the hub's own file) or by Discord.
  const linkCard = (e.type === 'link' || e.type === 'article' || e.type === 'video') && Boolean(web(e.url))
  const shown = thumbUrl ?? images[0]?.url
  const maker = linkCard ? (shown ? (fromHub(shown) ? 'hub' : 'discord') : 'hub') : shown && !fromHub(shown) ? 'picture' : null
  return (
    <article className={`embed-card${thumb ? ' has-thumb' : ''}${video ? ' has-video' : ''}${hug ? ' hugs-image' : ''}`} style={{ '--embed-color': hex(e.color), ...(hug && { width: `min(100%, ${hug + 32}px)` }) } as CSSProperties}>
      {maker && <PreviewInfo maker={maker} />}
      {e.provider?.name && <div className="embed-provider">{web(e.provider.url) ? <a href={web(e.provider.url)} target="_blank" rel="noreferrer noopener">{e.provider.name}</a> : e.provider.name}</div>}
      {author && (
        <div className="embed-author">
          {authorIcon && <img src={authorIcon} alt="" />}
          <span>{author}</span>
        </div>
      )}
      {title && <div className="embed-heading">{title}</div>}
      {e.description && (
        <div className="embed-description">
          <Markdown text={e.description} ctx={ctx} />
        </div>
      )}
      {e.fields?.length ? (
        <div className="embed-fields">
          {e.fields.map((f, i) => (
            <div key={i} className="embed-field" style={{ gridColumn: cols[i] }}>
              <div className="embed-field-label">{f.name}</div>
              <Markdown text={f.value} ctx={ctx} />
            </div>
          ))}
        </div>
      ) : null}
      {thumb && (
        <button className="embed-thumb" onClick={() => open([{ url: thumb, name: e.title ?? 'Thumbnail', width: e.thumbnail?.width, height: e.thumbnail?.height }], 0)} aria-label="Open thumbnail">
          <img src={thumb} alt="" loading="lazy" {...fit80(e.thumbnail)} />
        </button>
      )}
      {video ? (
        <div className="embed-media">
          <EmbedVideo e={e} onOpen={() => thumbUrl && open([{ url: thumbUrl, name: e.title ?? 'Video' }], 0)} />
        </div>
      ) : images.length ? (
        <div className="embed-media">
          {images.length === 1 ? <MediaCell item={images[0]!} onOpen={() => open(images, 0)} fit={{ maxW: 400, maxH: 300 }} /> : <Mosaic items={images} spoilers={images.map(() => false)} onOpen={(i) => open(images, i)} />}
        </div>
      ) : null}
      {(e.footer?.text || when) && (
        <div className="embed-footer">
          {footerIcon && <img src={footerIcon} alt="" />}
          <span>
            {e.footer?.text}
            {e.footer?.text && when && <span className="embed-dot"> • </span>}
            {when}
          </span>
        </div>
      )}
    </article>
  )
}

// An image or gif link shows bare, without the card; so does a plain video file.
function bare(e: Embed): boolean {
  if (e.type === 'image' || e.type === 'gifv') return Boolean(media(e.thumbnail) ?? media(e.video) ?? media(e.image))
  return e.type === 'video' && !e.title && !e.provider?.name && !e.author?.name && Boolean(media(e.video))
}

/** A message whose text is only the link its bare embed shows, as Discord hides it. */
export function onlyEmbedLink(content: string, embeds: Embed[]) {
  const text = content.trim()
  return Boolean(text) && !/\s/.test(text) && embeds.some((e) => bare(e) && e.url === text)
}

export function Embeds({ embeds, ctx }: { embeds: Embed[]; ctx: MarkdownContext }) {
  const [view, setView] = useState<{ items: Viewable[]; index: number } | null>(null)
  if (!embeds.length) return null
  const open = (items: Viewable[], index: number) => setView({ items, index })
  return (
    <div className="embeds">
      {group(embeds).map((g, i) => {
        const e = g.embed
        if (bare(e)) {
          if (e.type === 'gifv' && media(e.video))
            return (
              <div key={i} className={fromHub(media(e.video)) ? 'embed-gifv' : 'embed-gifv embed-remote'}>
              <InlineVideo
                className="gifv"
                src={media(e.video)}
                poster={media(e.thumbnail)}
                autoPlay
                muted
                loop
                playsInline
                style={e.video?.width && e.video.height ? { width: Math.round(e.video.width * Math.min(1, 400 / e.video.width, 300 / e.video.height)), aspectRatio: `${e.video.width} / ${e.video.height}` } : undefined}
              />
              {!fromHub(media(e.video)) && <PreviewInfo maker="picture" />}
              </div>
            )
          if (e.type === 'video')
            return (
              <div key={i} className="video-attachment">
                <InlineVideo src={media(e.video)} controls preload="metadata" playsInline />
              </div>
            )
          const m = e.thumbnail ?? e.image!
          const item: Viewable = { url: media(m)!, name: e.url?.split('/').pop()?.split('?')[0] || 'Image', width: m.width, height: m.height }
          // A picture from another site carries the same quiet note; the hub's own does not.
          return fromHub(item.url) ? (
            <MediaCell key={i} item={item} onOpen={() => open([item], 0)} fit={{ maxW: 550, maxH: 350 }} />
          ) : (
            <div key={i} className="embed-remote">
              <MediaCell item={item} onOpen={() => open([item], 0)} fit={{ maxW: 550, maxH: 350 }} />
              <PreviewInfo maker="picture" />
            </div>
          )
        }
        return <EmbedCard key={i} g={g} ctx={ctx} open={open} />
      })}
      {view && <Lightbox items={view.items} start={view.index} onClose={() => setView(null)} />}
    </div>
  )
}

// --- forwards, stickers, polls

/** `components`: the forwarded message's components, drawn by the caller; `attachments`: the files they leave unplaced. */
export function Forwarded({ snapshot, source, onSource, ctx, components, attachments = snapshot.attachments ?? [] }: { snapshot: Snapshot; source: string | null; onSource?: () => void; ctx: MarkdownContext; components?: ReactNode; attachments?: Attachment[] }) {
  return (
    <div className="forwarded">
      <div className="forwarded-label">
        <Icon name="forward" size={16} />
        Forwarded
      </div>
      <div className="forwarded-body">
        <Markdown text={snapshot.content} ctx={ctx} />
        <Embeds embeds={(snapshot.flags ?? 0) & SUPPRESS_EMBEDS ? [] : snapshot.embeds ?? []} ctx={ctx} />
        <Attachments attachments={attachments} flags={snapshot.flags} ctx={ctx} />
        {snapshot.sticker_items?.length ? <Stickers items={snapshot.sticker_items} /> : null}
        {components}
        <div className="forwarded-source">
          {source && (onSource ? <button className="link-button" onClick={onSource}>{source}</button> : <span>{source}</span>)}
          {source && <span className="embed-dot"> • </span>}
          <span className="num">{stamp(snapshot.timestamp)}</span>
        </div>
      </div>
    </div>
  )
}

function Sticker({ item }: { item: StickerItem }) {
  const [failed, setFailed] = useState(false)
  // Lottie stickers (format 3) need a player; they show by name, as when an image fails.
  if (failed || item.format_type === 3) return <span className="sticker missing" title={item.name}>{item.name}</span>
  const file = item.format_type === 4 ? 'gif' : 'png'
  return <img className="sticker" src={`https://media.discordapp.net/stickers/${item.id}.${file}?size=320`} alt={item.name} title={item.name} loading="lazy" onError={() => setFailed(true)} />
}

export function Stickers({ items }: { items: StickerItem[] }) {
  return (
    <div className="stickers">
      {items.map((s) => (
        <Sticker key={s.id} item={s} />
      ))}
    </div>
  )
}

function left(expiry: string | null): string {
  if (!expiry) return ''
  const s = Math.round((new Date(expiry).getTime() - Date.now()) / 1000)
  if (s <= 0) return 'Poll closed'
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m left`
  if (s < 86_400) return `${Math.round(s / 3600)}h left`
  return `${Math.round(s / 86_400)}d left`
}

export function PollCard({ poll }: { poll: Poll }) {
  const counts = new Map((poll.results?.answer_counts ?? []).map((c) => [c.id, c]))
  const total = [...counts.values()].reduce((sum, c) => sum + c.count, 0)
  const closed = poll.results?.is_finalized || (poll.expiry != null && new Date(poll.expiry).getTime() <= Date.now())
  const top = Math.max(0, ...[...counts.values()].map((c) => c.count))
  return (
    <div className={`poll${closed ? ' closed' : ''}`}>
      <div className="poll-question">{poll.question.text}</div>
      <div className="poll-hint">{closed ? 'Final results' : poll.allow_multiselect ? 'Select one or more answers' : 'Select one answer'}</div>
      <div className="poll-answers">
        {poll.answers.map((a) => {
          const c = counts.get(a.answer_id)
          const pct = total ? Math.round(((c?.count ?? 0) / total) * 100) : 0
          return (
            <div key={a.answer_id} className={`poll-answer${c?.me_voted ? ' mine' : ''}${closed && top > 0 && c?.count === top ? ' winner' : ''}`} style={{ '--pct': `${pct}%` } as CSSProperties}>
              <span className="poll-fill" />
              {a.poll_media.emoji?.name && !a.poll_media.emoji.id && <span>{a.poll_media.emoji.name}</span>}
              <span className="poll-text">{a.poll_media.text}</span>
              {c?.me_voted && <Icon name="check" size={18} className="poll-mine" />}
              <span className="poll-count num">
                {c?.count ?? 0} {c?.count === 1 ? 'vote' : 'votes'} <b>{pct}%</b>
              </span>
            </div>
          )
        })}
      </div>
      <div className="poll-foot num">
        {total} {total === 1 ? 'vote' : 'votes'}
        {!closed && poll.expiry && <span className="embed-dot"> • </span>}
        {closed ? <span className="embed-dot"> • Poll closed</span> : left(poll.expiry)}
      </div>
    </div>
  )
}
