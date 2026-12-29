// What a message carries besides its text, laid out like Discord's: attachment mosaics with a
// lightbox, video and audio players, text-file previews, file cards, embeds (rich cards, link
// previews, video and gif embeds), forwards, stickers and polls.

import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode, type VideoHTMLAttributes } from 'react'
import { createPortal, flushSync } from 'react-dom'
import type { Attachment, Embed, EmbedMedia, Poll, Snapshot, StickerItem } from './api.ts'
import { cardFiles } from './card-files.ts'
import { playOnOpen } from './display.ts'
import { api, ApiError, fetchFile, wholeFile } from './api.ts'
import { store, useAccessScope, useStore } from './store.ts'
import { can, P } from './perms.ts'
import { Dialog } from './Dialog.tsx'
import { openInWorkspace, openItemInWorkspace, showsInWorkspace } from './board-route.ts'
import { Frame } from './Frame.tsx'
import { PageWaits } from './LoadingRows.tsx'
import { Icon } from './icons.tsx'
import { useFocusKept, useModal } from './layers.ts'
import { displayText } from '../../src/hidden-words.ts'
import { FileWords, Markdown, type MarkdownContext } from './markdown.tsx'
import { isSpoiler, shownFileName } from './spoiler-file.ts'
import type { DraftFile } from './draft.ts'
import { hubShown, keepFrame, pictureLost, sentFilm, sentPicture, uploadKey, upSince } from './sent-files.ts'
import { useSendingFile } from './uploads.ts'
import { SendMark } from './SendMark.tsx'
import { clock, leave, leftIn, nearDay, shortDate } from './text.ts'
import { appCan, invoke, native } from './native.ts'
import { AudioPlayer } from './AudioPlayer.tsx'
import { playingFile } from './VoiceMini.tsx'
import { backWithHub } from './film-back.ts'
import { watchFilm } from './film-watch.ts'
import { fileWords, justText } from './copy-menu.tsx'
import { copyPicture, mediaLink, readable, textLink, useFileMenu, useImageMenu } from './image-menu.tsx'
import { attachmentPath, originalProblem } from './media-export.tsx'
import { isMobile, isPhone, useMobile, useReducedMotion } from './viewport.ts'
import { asSeen, motionAt, reducedMotion } from './motion.ts'
import { installPinch, naturalScale } from './pinch.ts'
import { ReelLightbox } from './Reel.tsx'
import { fromHub, PreviewInfo } from './preview-info.tsx'
import { fingerSpeed } from './finger-speed.ts'
import { completesSwipe } from './gesture.ts'
import { listen } from './perf.ts'
import { onReconnect, useFailed, useHubGone, useWhenBack } from './hub-away.ts'
import { notHere } from './NotHere.tsx'
import { errorSeen } from './load-record.ts'
import { ErrorRow } from './ErrorRow.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { WaitLine, WaitsLink } from './WaitRing.tsx'
import { useVideoCopy } from './video-copy.ts'
import { previewSize } from '../../src/preview-widths.ts'
import { attachmentId, hasPreview, keepPreview, previewsRead, readPreview } from './kept-previews.ts'
import { readyPictures, type ReadyPictures } from './ready-pictures.ts'
import { mediaKind } from '../../src/media-type.ts'
import { isText, languageOf, NO_WORDS, wordsOf } from './text-files.ts'
import { SPOILER_WORD } from '../../src/spoiler-text.ts'
import { useGuest } from './guests/frames.ts'
import { fits } from './window-fits.ts'
import { inSentence } from './direction.ts'
import { hubNow } from './hub-clock.ts'
import { refold } from './unfold.ts'
import { stillOpens } from './linux-media.ts'

const IS_VOICE = 1 << 13
const SUPPRESS_EMBEDS = 1 << 2

export function bytes(n: number) {
  return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(2)} KB` : `${(n / 1048576).toFixed(2)} MB`
}

// "Today at 15:45", "Yesterday at 09:10", "24/11/2026 15:45": Discord's footer timestamps.
export function stamp(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const near = nearDay(d)
  return near ? `${near} at ${clock(iso)}` : `${shortDate(d)} ${clock(iso)}`
}

const web = (url: unknown): string | undefined => (typeof url === 'string' && /^(https?:\/\/|\/)/i.test(url) ? url : undefined)
// Picture sources may also be inline images.
const pic = (url: unknown): string | undefined => web(url) ?? (typeof url === 'string' && /^data:image\/(png|jpe?g|gif|webp);/i.test(url) ? url : undefined)
const ext = (name: string) => /\.([a-z0-9]+)$/i.exec(name.split('?')[0]!)?.[1]?.toLowerCase() ?? ''
export const kindOf = (a: Attachment): 'image' | 'video' | 'audio' | 'text' | 'file' => {
  const media = mediaKind(a)
  if (media) return media
  if (a.size <= 100_000 && isText(a)) return 'text'
  return 'file'
}
export { isSpoiler }

// --- lightbox

/** `url`: empty while the picture is still being made (a PDF's page). `small`: what else there is of it. `alt`: the description
 *  the sender gave the picture (Discord's alt text). `file`: what Download saves when the picture is a view of a file (a PDF's
 *  page): the file itself, not the picture. */
export type Viewable = { fileId?: string; /** Its number in the words of a voice note. */ n?: number; url: string; small?: string; name: string; tint?: string; alt?: string; size?: number; width?: number | null; height?: number | null; video?: boolean; inline?: HTMLVideoElement | null; file?: { url: string; name: string }; /** A file still going up: its id in the row (sent-files.ts). */ upload?: string; /** In a reel (Reel.tsx): which it is, the message it is of, who posted that, and the way to it. */ reel?: { id: string; message: string; posted?: () => Posted; jump?: () => void } }
/** A picture to draw on. `seen`: the address of what the page shows of it. */
export type ToDraw = Pick<Viewable, 'url' | 'name' | 'width' | 'height'> & { seen?: string }
/** Who posted what the viewer shows, and when: Discord's line at the viewer's top left. Forward is the message's own. */
export type Posted = { name: string; avatar?: ReactNode; at: string; forward?: () => void; react?: (at: DOMRect) => void; /** Draw on a picture of it and answer with that. */ draw?: (picture: ToDraw) => void; /** The message it is of, in a chat whose pictures follow one another (Reel.tsx). */ message?: string }

// A separate button, never part of the picture's open or long-press target.
// The description can be much longer than its tile, so give it a scrolling dialog.
function ImageDescription({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="alt-badge" aria-label="Image description" aria-haspopup="dialog" title="Image description"
        onContextMenu={e => { e.preventDefault(); e.stopPropagation() }}
        onClick={e => { e.stopPropagation(); setOpen(true) }}>
        <span>ALT</span>
      </button>
      {open && (
        <Dialog title="Image description" layer="alt-description" onClose={() => setOpen(false)}>
          <div className="alt-text" dir="auto">{text}</div>
        </Dialog>
      )}
    </>
  )
}

// Match the contained picture at both ends of the move, including the
// empty space above a wide picture or beside a tall one.
function tileFrame(img: HTMLImageElement, tile: HTMLImageElement) {
  if (reducedMotion()) return false
  // A tiny picture occupies only its own pixels inside the cell.
  const cell = (tile.closest('.media-cell') ?? tile).getBoundingClientRect()
  const photo = tile.getBoundingClientRect(), b = img.getBoundingClientRect()
  const left = Math.max(cell.left, photo.left), top = Math.max(cell.top, photo.top)
  const r = { left, top, width: Math.min(cell.right, photo.right) - left, height: Math.min(cell.bottom, photo.bottom) - top }
  if (r.width <= 0 || r.height <= 0 || !b.width || !b.height || top + r.height <= 0 || top >= innerHeight) return false
  // Closed while it still comes from its tile, it is not yet at its place, which is what both ways are measured from.
  const on = new DOMMatrix(getComputedStyle(img).transform)
  const scale = Math.min(r.width / b.width, r.height / b.height) * on.a
  const x = r.left + r.width / 2 - b.left - b.width / 2 + on.e
  const y = r.top + r.height / 2 - b.top - b.height / 2 + on.f
  img.style.setProperty('--tile-transform', `translate(${x}px, ${y}px) scale(${scale})`)
  return true
}

/** What can be painted of a picture in the next frame. `rough`: its colours alone. `bare`: nothing yet, the browser is given
 *  the file as it is; `lost`: which turned out not to load. */
type Stand = { src: string; naturalWidth?: number; naturalHeight?: number; rough?: boolean; bare?: boolean; lost?: boolean }
const standOf = (src: string, { naturalWidth, naturalHeight }: HTMLImageElement): Stand => ({ src, naturalWidth, naturalHeight })
const tintOf = (item: Viewable) => (item.tint && !item.video ? `data:image/webp;base64,${item.tint}` : undefined)
/** The same picture whatever its address was signed with, and a document's page however it is drawn. */
const pictureOf = (item: Viewable) => (item.file?.url ?? item.url).split('?')[0]

// The box a picture has in the viewer, whatever stands for it: that of the file itself (media.css), so nothing moves as the
// file takes its place. One of unknown size has what is seen of it, and a document's page fills the stage.
const alike = (a: number, b: number) => Math.abs(a / b - 1) < 0.05
function pictureBox(item: Viewable, seen?: { naturalWidth?: number; naturalHeight?: number }, fill = false) {
  const known = Boolean(item.width && item.height)
  let w = known ? item.width! : seen?.naturalWidth, h = known ? item.height! : seen?.naturalHeight
  if (!w || !h) return undefined
  // A photo held upright is recorded lying down: its file says to turn it.
  const shape = seen?.naturalWidth && seen.naturalHeight ? seen.naturalWidth / seen.naturalHeight : w / h
  if (alike(shape, h / w) && !alike(shape, w / h)) [w, h] = [h, w]
  return { '--picture-width': fill ? '100%' : `${w}px`, '--picture-ratio': String(w / h) } as CSSProperties
}

// A page opened before it was drawn: nothing, at its shape.
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='

/** A picture in the viewer's strip: at first what there is of it (`first`), then what is better, each only once it is
 *  decoded, as an <img> new on the page shows nothing until then. `copy`: the hub's for this screen. `whole`: the file itself
 *  is to be shown. */
function ViewerPicture({ item, first, copy, current, whole, fill, ready, style, ...img }: Omit<ComponentProps<'img'>, 'src'> & { item: Viewable; first: () => Stand | undefined; copy?: string; current: boolean; whole: boolean; fill?: boolean; ready: ReadyPictures }) {
  const [shown, setShown] = useState<Stand>(() => first() ?? { src: (current && !whole && copy) || item.url || BLANK, bare: true })
  useEffect(() => {
    let live = true
    const rank = (src: string) => (src === item.url ? 0 : src === copy ? 1 : 2)
    // The file itself only of the one he looks at: a photo is tens of megabytes decoded.
    const better = [...(whole ? [item.url] : []), ...(copy && ((current && !whole) || shown.rough || ready.holds(copy)) ? [copy] : [])].filter((src) => src && rank(src) < rank(shown.src))
    const get = async (src: string) => {
      await ready.ask(src)
      const here = ready.here(src)
      if (live && here) setShown((was) => (rank(src) < rank(was.src) ? standOf(src, here) : was))
      return here
    }
    void Promise.all(better.map(get)).then(async (came) => {
      // No copy of it to be had.
      if (live && current && !whole && !item.video && rank(shown.src) > 1 && !came.some(Boolean)) came.push(await get(item.url))
      // Nothing of it but its colours will come: the browser says so in its place.
      if (live && current && shown.rough && !came.some(Boolean)) setShown({ src: item.url, bare: true })
    })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.url, copy, current, whole])
  // The browser's words for one that is lost stand in the middle, not in the corner of its box.
  return <img {...img} src={shown.src} decoding={shown.bare ? undefined : 'sync'} style={{ ...(!shown.lost && pictureBox(item, shown, fill)), ...style }}
    onError={() => setShown((was) => (was.src === copy && copy !== item.url ? { src: item.url, bare: true } : { ...was, lost: true }))}
    onLoad={(e) => { const now = e.currentTarget; if (now.naturalWidth !== shown.naturalWidth && now.getAttribute('src') === shown.src) setShown({ ...shown, naturalWidth: now.naturalWidth, naturalHeight: now.naturalHeight }) }} />
}

// How many of the file's own pixels lie on one of the page's, whatever copy stands for it.
const density = (el: HTMLElement, { width, height }: Viewable) => (width && height ? Math.sqrt((width * height) / (el.offsetWidth * el.offsetHeight)) : naturalScale(el))
// A double tap has a picture fill the screen, at least at twice its fit: at that alone the words of a wide or a tall
// screenshot are no larger than dust. A small one goes no further than that, or it would be a blur.
const fills = (el: HTMLElement, item: Viewable) => Math.max(2, Math.min(density(el, item), Math.max(window.innerWidth / el.offsetWidth, window.innerHeight / el.offsetHeight)))
// Two fingers bring it to where each of its own pixels is two of the screen's, and a tiny one to the screen's width or height.
const farthest = (el: HTMLElement, item: Viewable) =>
  Math.max(5, Math.min(window.innerWidth / el.offsetWidth, window.innerHeight / el.offsetHeight), (2 * density(el, item)) / devicePixelRatio)

const ALONE: number[] = []
// Each side of a photo at its fit has more than so many of its pixels to one of the screen's: a copy looks the same.
const PLENTY = 2.5
// So many before a reel's end what follows is asked for.
const REEL_AHEAD = 4
/** `onWant`: the items are a document's pages, drawn as the viewer asks for them: which it wants, the most urgent first, and how
 *  many pixels wide each stands in it.
 *  `onNear`: the items are a reel, which has a beginning and an end and can grow at both: told as he comes near one.
 *  `tileOf`: the picture on the page that one of them comes out of and goes back into, where it is no message's own. */
export function Lightbox({ items, start, onClose: closed, posted: own, onWant, tiles, onJump, onNear, onAt, tileOf }: { items: Viewable[]; start: number; onClose: (index: number) => void; posted?: Posted; onWant?: (pages: { index: number; pixels: number }[]) => void; tiles?: HTMLElement | null; onJump?: () => void; onNear?: (end: -1 | 1) => void; onAt?: (item: Viewable) => void; tileOf?: (item: Viewable) => HTMLImageElement | null | undefined }) {
  // `on`: the way he goes. `turns` count on round the end, so each picture of the strip keeps its element as it becomes this one. `opened`: the one
  // he pressed, not come to by a step.
  const [{ index: place, id, turns, on, opened }, setPlace] = useState({ index: start, id: items[start]?.reel?.id, turns: 0, on: -1, opened: true })
  // Its number in a reel changes as more come before it. One that has gone leaves its place to the next.
  const found = id === undefined ? -1 : items.findIndex((it) => it.reel?.id === id)
  const index = found >= 0 ? found : id !== undefined ? Math.min(place, items.length - 1) : items[place] ? place : 0, item = items[index]!
  const reel = Boolean(onNear), posted = item.reel?.posted ? item.reel.posted() : own, jump = item.reel?.jump ?? onJump
  // Of a reel's he is told how many the message has.
  const set = reel ? items.filter((it) => it.reel?.message === item.reel?.message) : items, nth = reel ? set.indexOf(item) : index
  // Which of the two beside it stand in the strip: only while it moves.
  const [sides, setSides] = useState(ALONE)
  const stands = useRef(sides)
  const layer = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = layer.current!
    viewers.add(box)
    refreshPlayers()
    return () => {
      viewers.delete(box)
      // Let the outgoing player return its final frame before an inline player reacquires it.
      queueMicrotask(refreshPlayers)
    }
  }, [])
  const current = useRef(index)
  current.current = index
  // Use only pictures already shown by this message. Never reveal an unopened spoiler.
  const previewAt = (i: number) => {
    const it = items[i]
    if (it && tileOf) return tileOf(it)?.naturalWidth ? tileOf(it)! : null
    const root = it?.reel?.posted ? document.getElementById(`m-${it.reel.message}`) : tiles
    if (!it || !root) return null
    const same = [...root.querySelectorAll('.media-cell:not(.spoiler)')].filter((cell) => cell.getAttribute('data-picture') === it.url)
    const cell = same[items.slice(0, i).filter((other) => other.url === it.url && other.reel?.message === it.reel?.message).length]
    const tile = cell?.querySelector<HTMLImageElement>('.media-open img')
    return tile?.naturalWidth ? tile : null
  }
  const tileAt = (i: number) => isMobile() ? previewAt(i) : null
  const beside = (by: number) => (reel ? index + by : (((index + by) % items.length) + items.length) % items.length)
  const has = (by: number) => Boolean(items[beside(by)])
  const [ready] = useState(readyPictures)
  const [room] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }))
  // The hub's copy for this screen. Of a film, its still.
  const screenCopy = (it: Viewable) => {
    if (it.video) return sentFilm(it.url)?.still ?? (it.url.startsWith('/attachments/') ? posterOf(it.url) : undefined)
    return previewUrl(it.url, it.width, it.width && it.height ? Math.min(room.width, room.height * it.width / it.height) : room.width)
  }
  /** What can stand for it while the file itself is on its way. */
  const standIns = (it: Viewable) => [screenCopy(it), it.small].flatMap((src) => src || [])
  // The best there is of a picture that can be painted in the next frame.
  const best = (i: number): Stand | undefined => {
    const it = items[i]
    if (!it) return undefined
    const tint = tintOf(it)
    for (const src of [it.url, ...standIns(it)]) {
      const here = ready.here(src)
      if (here) return standOf(src, here)
    }
    const tile = previewAt(i)
    if (tile) return standOf(tile.currentSrc, tile)
    const colours = tint && ready.here(tint)
    return colours ? { ...standOf(tint, colours), rough: true } : undefined
  }
  const onClose = () => {
    strip.current.close()
    // A step that still waits for its picture has been made all the same, but it is not that picture that flies home.
    const waits = waiting.current, selected = now.current.beside(waits?.by ?? 0)
    const box = layer.current, img = picture.current, tile = waits ? null : tileAt(selected)
    if (box && !box.hasAttribute('data-leaving') && img && tile && !box.hasAttribute('data-pinched') && tileFrame(img, tile)) {
      box.dataset['returning'] = ''
    }
    // The chat behind is his as soon as it starts to go.
    modal.release()
    leave(box, () => closed(selected), 130, true, () => { delete box?.dataset['returning']; modal.again() }, modal.waits)
  }
  // The copy that goes under it while it moves (pinch.ts): of one that nothing shines through, and whose size is known.
  const small = !item.video && item.width && item.height && /\.(jpe?g|heic|heif)$/i.test(item.name) && screenCopy(item) !== item.url ? screenCopy(item) : undefined
  const looked = useRef(item)
  looked.current = item
  // A large photo is shown as this copy until he zooms into it: at its fit the file's pixels are more than the screen has,
  // and decoded they are what keeps him waiting and what fills a phone's memory.
  const shape = Math.min(room.width / (item.width || 1), room.height / (item.height || 1)) * devicePixelRatio
  const enough = Boolean(small) && shape < 1 / PLENTY
  // How far it is zoomed, once it rests (pinch.ts).
  const [pinchScale, setPinchScale] = useState(1)
  const picture = useRef<HTMLImageElement>(null), under = useRef<HTMLElement>(null)
  const touched = useRef(false)
  const stage = useRef<HTMLDivElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  // The next and the last are fetched and decoded before he turns to them, as large as this screen shows them, and every
  // picture's colours. The file itself stays while there is no copy of it yet, for a turn straight back.
  // In a reel the one after the next too: two quick turns find it there.
  const next = items.length > 1 ? [...new Set([beside(1), beside(-1), ...(reel ? [beside(2 * on)] : [])])].flatMap((i) => items[i] ?? []) : []
  useEffect(() => {
    const colours = (reel ? items.slice(Math.max(0, index - 4), index + 5) : items).flatMap((it) => tintOf(it) ?? []), copies = next.flatMap(standIns)
    ready.keep([item.url, ...standIns(item), ...colours, ...copies, ...next.filter((it) => !ready.here(screenCopy(it) ?? '')).map((it) => it.url)])
    for (const src of [...colours, ...copies]) void ready.ask(src, true)
    if (enough) ready.fetch(item.url)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, item.url, items.length, next.map((it) => it.url).join(' ')])
  useEffect(() => () => ready.keep([]), [ready])
  useEffect(() => {
    if (!onNear) return
    onAt?.(item)
    if (index < REEL_AHEAD) onNear(-1)
    if (items.length - index <= REEL_AHEAD) onNear(1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, items.length])
  // The page he waits for, the one he looks at, as large as he has zoomed it, and those he can turn to, as they fit the stage.
  const fitted = useRef({ width: 0, height: 0 })
  const want = () => {
    const box = stage.current
    if (!box?.clientWidth || !onWant) return
    fitted.current = { width: box.clientWidth, height: box.clientHeight }
    onWant([...new Set([waiting.current?.by ?? 0, 0, 1, -1].map(beside))].map((i) => {
      const { width, height } = fitted.current, fit = Math.min(width, height * (items[i]!.width! / items[i]!.height!))
      return { index: i, pixels: Math.ceil((i === index ? fit * pinchScale : fit) * devicePixelRatio) }
    }))
  }
  useLayoutEffect(() => {
    const box = stage.current
    if (!box || !onWant) return
    const observer = new ResizeObserver(() => now.current.want())
    observer.observe(box)
    return () => observer.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, pinchScale, items.length, onWant])
  // On a phone and an iPad it comes out of its tile.
  useLayoutEffect(() => {
    const img = picture.current, tile = tileAt(index)
    if (!img || !tile || !layer.current) return
    layer.current.dataset['mosaic'] = ''
    if (tileFrame(img, tile)) img.dataset['opening'] = ''
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // The picture `by` further on is this one from the next frame, with its name in the bar, at its fit. `along`: which others
  // stand in the strip with it.
  const move = (by: number, along = ALONE) => {
    waiting.current = undefined
    stands.current = along
    flushSync(() => {
      setPlace({ index: beside(by), id: items[beside(by)]?.reel?.id, turns: turns + by, on: Math.sign(by), opened: false })
      setSides(along)
    })
    pinched.current?.interrupt()
    pinched.current?.reset()
  }
  // At once where there is something of the next to show. Else this one stays, with its name, until there is or it is known
  // that there will be none. Steps meanwhile add up, but for those of a key held down.
  const waiting = useRef<{ by: number }>(undefined)
  const step = (by: number, held = false) => {
    if (held && waiting.current) return
    strip.current.finish()
    // More steps than there are pictures that way go to the last.
    let go = (waiting.current?.by ?? 0) + by
    while (go && !now.current.has(go)) go -= Math.sign(go)
    // He asks for more where there is none yet.
    if (!go) onNear?.(by < 0 ? -1 : 1)
    const mine = go ? { by: go } : undefined
    waiting.current = mine
    if (!mine) return
    const { best, beside, move, arrive } = now.current
    if (best(beside(go))) return move(go)
    arrive(mine)
  }
  const arrive = (mine: { by: number }) => {
    const it = items[beside(mine.by)]!, some = [tintOf(it), ...standIns(it)].flatMap((src) => src ?? [])
    if (!it.url) return want()
    void Promise.any(some.map(async (src) => { if (!(await ready.ask(src))) throw new Error(src) })).catch(() => (it.video ? undefined : ready.ask(it.url))).then(() => {
      if (waiting.current !== mine || !layer.current?.isConnected) return
      strip.current.finish()
      now.current.move(mine.by)
    })
  }
  // The page he waits for has been drawn.
  const came = waiting.current && items[beside(waiting.current.by)]?.url
  useEffect(() => {
    if (came && waiting.current) arrive(waiting.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [came])
  // A phone's and an iPad's is Discord's app's: X, the picture's menu, and who posted it at the foot.
  const mobile = useMobile()
  // One tap puts its bars away and brings them back, once no second tap can make a zoom of it (pinch.ts).
  const [bare, setBare] = useState(false)
  const tap = useRef(0)
  const tapOnce = () => {
    window.clearTimeout(tap.current)
    tap.current = window.setTimeout(() => setBare((b) => !b), 330)
  }
  useEffect(() => () => window.clearTimeout(tap.current), [])
  const ours = readable(item.file?.url ?? item.url)
  const forward = posted?.forward && (() => { closed(current.current); posted.forward!() })
  const image = useImageMenu(item.video || !item.url ? null : item, {
    forward: mobile ? forward : undefined,
    draw: posted?.draw && !item.file ? () => { closed(current.current); posted.draw!({ ...item, seen: picture.current?.currentSrc }) } : undefined,
  })
  // The top layer while open: Esc closes, the arrows step, Tab stays inside, and focus goes
  // back to the picture's thumbnail afterwards.
  const modal = useModal(layer, () => onClose(), {
    key: (e) => {
      if (e.key === 'Tab') setBare(false)
      if (items.length < 2 || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
      step(e.key === 'ArrowLeft' ? -1 : 1, e.repeat)
      e.preventDefault()
      e.stopPropagation()
    },
  })
  useEffect(() => close.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions), [])
  // Its bar is another one at an iPad's width, and its arrows go with the last neighbour: focus stays in the viewer.
  const kept = useFocusKept(layer, '.lightbox-bar, .lightbox-nav', '.lightbox-bar [aria-label="Close"]')
  // Fingers, a double tap, a mouse's click or a trackpad's pinch zoom the picture, not the page (pinch.ts), all to the same
  // zoom; once zoomed a finger, a drag or a wheel moves it about.
  const pinched = useRef<ReturnType<typeof installPinch> | null>(null), pages = useRef(Boolean(onWant))
  const [pinchZoomed, setPinchZoomed] = useState(false)
  const magnify = (x?: number, y?: number) => {
    strip.current.finish()
    pinched.current?.toggle(x, y)
  }
  useEffect(() => {
    const box = layer.current
    if (!box) return
    const p = installPinch(box, () => picture.current, () => false, listen, { doubleTap: 'touch', wheel: 'pan', mouse: true, under: () => under.current, ...pages.current ? { full: () => 2 } : { full: (el: HTMLElement) => fills(el, looked.current), max: (el: HTMLElement) => farthest(el, looked.current) }, onRest: setPinchScale, still: reducedMotion })
    pinched.current = p
    // Only update the toolbar on crossing the fit boundary, not on every move.
    const fit = new MutationObserver(() => setPinchZoomed(box.hasAttribute('data-pinched')))
    fit.observe(box, { attributeFilter: ['data-pinched'] })
    return () => { fit.disconnect(); p.stop(); pinched.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Phones and iPads: a vertical swipe throws the picture away; a short, slow one lets it spring back.
  // A sideways swipe draws the strip: this picture, and beside it the next or the last, each on a page of its own as wide as
  // the stage, with the gallery's gutter between. So a picture comes and goes over the edge, and beside one at rest there is
  // nothing of another, however narrow it is. On whole pixels, or the one that lands would be drawn anew.
  const way = (by: number) => by * (stage.current!.clientWidth + 8)
  /** The one on that side stands in the strip, if there is anything of it to show. */
  const joined = (by: number) => {
    if (stands.current.includes(by)) return true
    if (items.length < 2 || !has(by) || !best(beside(by))) return false
    stands.current = [...stands.current, by]
    flushSync(() => setSides(stands.current))
    return true
  }
  const latest = { best, beside, has, near: onNear, move, step, arrive, want, joined, onClose, many: reel || items.length > 1 }, now = useRef(latest)
  now.current = latest
  /** `finish`: a turn on its way is done, and a finger's own drag is dropped. `close`: only the turn. `cancel`: both are dropped. */
  const strip = useRef({ finish: () => {}, close: () => {}, cancel: () => {} })
  useLayoutEffect(() => {
    const box = layer.current, el = stage.current
    if (!box || !el) return
    // `zoomed`: on an enlarged picture, which the finger moves about (pinch.ts), and turns only from its edge.
    let start: { x: number; y: number; zoomed: boolean } | null = null
    let dy = 0
    let dx = 0
    let sideways = false
    // Where the strip is, where it was as the finger took it up, and what takes it on to a picture (`by`: 0 is this one).
    let at = 0
    let from = 0
    let turn: { run: Animation; by: number } | undefined
    const put = (x: number) => { at = x; el.style.transform = x ? `translateX(${x}px)` : '' }
    let still = false
    // On the touch events' own time (timeStamp), which only runs forward at its own pace. Read from
    // the wall clock, a clock set forward as the finger lifted (a network time correction) made a
    // still finger of a fling.
    const across = fingerSpeed(), along = fingerSpeed()
    const show = (y: number) => {
      el.style.translate = y ? `0 ${y}px` : ''
      box.style.setProperty('--fade', String(1 - Math.min(1, Math.abs(y) / (window.innerHeight * 0.5)) * 0.8))
      box.style.setProperty('--fade-bar', String(1 - Math.min(1, Math.abs(y) / (window.innerHeight * 0.15))))
    }
    const reset = () => {
      turn?.run.cancel()
      turn = undefined
      put(0)
      setSides(stands.current = ALONE)
      delete box.dataset['drag']
      box.style.removeProperty('--fade')
      box.style.removeProperty('--fade-bar')
      el.style.translate = ''
    }
    // The strip has come to its picture, which stays where it is: the new place, its bar and the strip at rest are of one
    // frame. Put to rest before the new place was drawn, it showed the picture he had left once more.
    const land = () => {
      if (turn?.by) now.current.move(turn.by)
      reset()
    }
    const slide = (by: number) => {
      const run = el.animate([{ transform: `translateX(${at}px)` }, { transform: `translateX(${-way(by)}px)` }], { duration: 160, easing: 'ease-out', fill: 'forwards' })
      turn = { run, by }
      void run.finished.then(() => { if (turn?.run === run) land() }, () => {})
    }
    // A finger that comes down on a strip on its way takes it up where it is. The turn is done: what it went to is this
    // picture now, and the one before stands beside it until the strip rests.
    const caught = ({ run, by }: { run: Animation; by: number }) => {
      const x = asSeen(el, (style) => new DOMMatrixReadOnly(style.transform).m41) + way(by)
      turn = undefined
      if (by) now.current.move(by, [-by])
      run.cancel()
      put(x)
    }
    const down = (e: TouchEvent) => {
      window.clearTimeout(tap.current)
      if (!isMobile()) return
      // Zoomed by a pinch (data-pinched, pinch.ts) a finger moves the picture, not throws it.
      if (e.touches.length !== 1 || (window.visualViewport?.scale ?? 1) > 1.01 || (e.target as Element).closest('.lightbox-bar, .lightbox-nav')) {
        if (start && (dy || sideways || at)) reset()
        else if (turn && e.touches.length > 1) land()
        return void (start = null)
      }
      if (turn) caught(turn)
      from = at
      start = { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY, zoomed: box.hasAttribute('data-pinched') }
      across.start(start.x, e.timeStamp)
      along.start(start.y, e.timeStamp)
      dy = 0
      dx = 0
      sideways = false
    }
    const move = (e: TouchEvent) => {
      if (!start) return
      const x = e.touches[0]!.clientX - start.x
      const y = e.touches[0]!.clientY - start.y
      across.add(e.touches[0]!.clientX, e.timeStamp)
      along.add(e.touches[0]!.clientY, e.timeStamp)
      // Taken up at its edge and drawn on over it, the next comes in beside it, as beside one at its fit.
      if (start.zoomed && !sideways) {
        if (Math.hypot(x, y) < 12) return
        const edges = pinched.current?.edges(), over = x < 0 ? edges?.after : edges?.before
        if (!over || Math.abs(x) < Math.abs(y) * 1.5 || !now.current.many || !now.current.has(x < 0 ? 1 : -1)) return void (start = null)
        pinched.current?.interrupt()
        start = { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY, zoomed: true }
        sideways = true
        still = reducedMotion()
        if (!still) box.dataset['drag'] = ''
        return e.preventDefault()
      }
      // A diagonal page turn can start with a few vertical pixels. Let the
      // dominant direction win until a deliberate pull is established.
      if (!sideways && Math.abs(dy) < 40 && Math.abs(x) > 12 && Math.abs(x) > Math.abs(y)) {
        if (dy) { reset(); dy = from = 0 }
        if (!now.current.many) return void (start = null)
        sideways = true
        still = reducedMotion()
        if (!still) box.dataset['drag'] = ''
      }
      if (sideways) {
        dx = x
        e.preventDefault()
        // Past the last of a reel there is nothing: it gives a little, and comes back.
        const to = from + x, over = to < 0 ? 1 : -1
        if (!still) put(!to ? 0 : !now.current.has(over) ? to * 0.3 : now.current.joined(over) ? to : 0)
        return
      }
      if (!dy) {
        if (Math.abs(y) < 16 || Math.abs(y) < Math.abs(x) * 1.5) return
        still = reducedMotion()
        if (!still) box.dataset['drag'] = ''
        // Caught on its way across, it goes on to its place.
        if (at) slide(0)
      }
      dy = y || 1
      e.preventDefault()
      if (!still) show(dy)
    }
    const up = (e: TouchEvent) => {
      if (start && sideways) {
        start = null
        sideways = false
        if (!now.current.has(dx < 0 ? 1 : -1)) now.current.near?.(dx < 0 ? 1 : -1)
        const by = completesSwipe(false, across.at(e.timeStamp) * Math.sign(dx), Math.abs(dx) > Math.min(80, window.innerWidth * 0.2)) && now.current.has(dx < 0 ? 1 : -1) ? (dx < 0 ? 1 : -1) : 0
        if (still || (by && !now.current.joined(by))) {
          reset()
          if (by) now.current.step(by)
        } else if (by || at) slide(by)
        else reset()
        return
      }
      if (!start || !dy) {
        // Caught and let go of as it was, it goes on to its place.
        if (start && at) slide(0)
        return void (start = null)
      }
      start = null
      const speed = along.at(e.timeStamp)
      const done = Math.abs(dy) > window.innerHeight * 0.25 || (Math.abs(speed) > 0.5 && Math.sign(speed) === Math.sign(dy))
      delete box.dataset['drag']
      if (!done) return reset()
      if (!still && !tileAt(current.current)) show(Math.sign(dy) * window.innerHeight)
      now.current.onClose()
    }
    const offDown = listen(box, 'touchstart', down, { passive: true })
    const offMove = listen(box, 'touchmove', move, { passive: false })
    const offUp = listen(box, 'touchend', up)
    // A late lift or page animation belongs to the original image and viewport.
    // Cancel the stroke, not the reader's zoom, when the page is interrupted.
    const cancel = () => {
      start = null
      pinched.current?.interrupt()
      reset()
    }
    strip.current = {
      finish: () => { start = null; if (turn) land(); else reset() },
      close: () => { if (turn?.by) land() },
      cancel,
    }
    let width = window.innerWidth, height = window.innerHeight
    const resized = () => {
      if (width === window.innerWidth && height === window.innerHeight) return
      width = window.innerWidth
      height = window.innerHeight
      cancel()
    }
    const hidden = () => { if (document.hidden) cancel() }
    box.addEventListener('touchcancel', cancel)
    window.addEventListener('resize', resized)
    window.addEventListener('pagehide', cancel)
    window.addEventListener('vocorum:resumed', cancel)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      cancel()
      offDown()
      offMove()
      offUp()
      box.removeEventListener('touchcancel', cancel)
      window.removeEventListener('resize', resized)
      window.removeEventListener('pagehide', cancel)
      window.removeEventListener('vocorum:resumed', cancel)
      document.removeEventListener('visibilitychange', hidden)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Another picture in this one's place (what it was opened from has changed): what was under way was the old one's.
  const drawn = useRef(turns), which = pictureOf(item)
  useLayoutEffect(() => {
    if (drawn.current !== turns) return
    waiting.current = undefined
    strip.current.cancel()
    pinched.current?.reset()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [which, reel ? 0 : items.length])
  useLayoutEffect(() => { drawn.current = turns })
  return <>{createPortal(
    <div ref={layer} onFocusCapture={kept} className="lightbox" role="dialog" aria-modal="true" aria-label={item.name} data-bare={mobile && bare ? '' : undefined}
      onClick={mobile ? tapOnce : () => { if (!pinched.current?.justDragged()) onClose() }}>
      {mobile ? <div className="lightbox-bar" onClick={stop}>
        <button ref={close} className="icon-button" onClick={onClose} aria-label="Close" title="Close (Esc)">
          <Icon name="close" />
        </button>
        <span className="lightbox-count num">{set.length > 1 && `${nth + 1} of ${set.length}`}</span>
        {!item.video && item.alt?.trim() && <ImageDescription text={item.alt} />}
        {jump && <button className="viewer-action viewer-jump" onClick={jump} aria-label="Jump to message" title="Jump to message">Jump</button>}
        {!ours && item.video && <a className="icon-button" href={item.url} target="_blank" rel="noreferrer noopener" aria-label="Open in Browser" title="Open in Browser">
          <Icon name="external" />
        </a>}
        {ours && <a className="icon-button" href={item.file?.url ?? item.url} download={item.file?.name ?? item.name} aria-label="Download" title="Download">
          <Icon name="download" />
        </a>}
        {image.open && <button type="button" className="icon-button" aria-haspopup="menu" aria-label="Image actions" title="Image actions" onClick={image.open}><Icon name="more" /></button>}
      </div> : <div className="lightbox-bar" onClick={stop}>
        {posted && (
          <span className="lightbox-by desk-only">
            {posted.avatar}
            <span className="lightbox-author" dir="auto">{posted.name}</span>
            <time className="num" dateTime={new Date(posted.at).toISOString()}>{stamp(posted.at)}</time>
          </span>
        )}
        <span className="lightbox-name" dir="auto">{item.name}</span>
        <span className="lightbox-meta num">
          {set.length > 1 && `${nth + 1} of ${set.length}`}
          {set.length > 1 && item.size != null && ' · '}
          {item.size != null && bytes(item.size)}
        </span>
        {!item.video && item.alt?.trim() && <ImageDescription text={item.alt} />}
        {jump && <button className="viewer-action viewer-jump" onClick={jump} aria-label="Jump to message" title="Jump to message">Jump</button>}
        {!item.video && <button className="viewer-action" onClick={() => magnify()}>{pinchZoomed ? 'Fit' : 'Zoom in'}</button>}
        {posted && ours && !item.video && !item.file && (
          <button type="button" className="viewer-action desk-only" aria-label="Copy Image" title="Copy Image"
            onClick={() => { if (picture.current) void copyPicture(item.url, item.name, picture.current) }}>
            <Icon name="copy" size={20} />
          </button>
        )}
        {posted?.forward && (
          <button className="viewer-action desk-only" onClick={forward} aria-label="Forward" title="Forward">
            <Icon name="forward" size={22} /> <span className="viewer-words">Forward</span>
          </button>
        )}
        {ours && <a className="viewer-action" href={item.file?.url ?? item.url} download={item.file?.name ?? item.name} aria-label="Download" title="Download">
          <Icon name="download" size={22} /> <span className="viewer-words">Download</span>
        </a>}
        {(posted || !ours) && (
          <a className={ours ? 'viewer-action desk-only' : 'viewer-action'} href={mediaLink(item.url)} target="_blank" rel="noreferrer noopener" aria-label="Open in Browser" title="Open in Browser">
            <Icon name="external" size={22} /> <span className="viewer-words">Open in Browser</span>
          </a>
        )}
        <button ref={close} className="icon-button" onClick={onClose} aria-label="Close" title="Close (Esc)">
          <Icon name="close" />
        </button>
      </div>}
      <div ref={stage} data-clear className={`lightbox-stage${items.length === 1 && !item.video && !onWant ? ' lone-picture' : ''}`}>
        {[-1, 0, 1].filter((by) => !by || sides.includes(by)).map((by) => {
          const i = beside(by), it = by ? items[i]! : item, still = it.video ? best(i) : undefined
          const picturing = { item: it, first: () => best(i), copy: screenCopy(it), current: !by, whole: !by && !it.video && (!enough || pinchScale > 1), fill: Boolean(onWant), ready }
          return (
            <Fragment key={`${turns + by} ${pictureOf(it)}`}>
              {by ? (still || !it.video) && <ViewerPicture {...picturing} className="viewer-neighbour" style={{ translate: `${way(by)}px` }} alt="" />
                : it.video ? <ViewerVideo key={it.url} item={it} stand={opened ? undefined : still} first={screenCopy(it)}><ViewerPicture {...picturing} className="viewer-still" alt="" /></ViewerVideo>
                : (
                  <ViewerPicture
                    {...picturing}
                    ref={picture}
                    alt={it.alt?.trim() || it.name}
                    {...image.press}
                    onPointerDown={(e) => ((touched.current = e.pointerType === 'touch'), (image.press['onPointerDown'] as (e: React.PointerEvent<HTMLElement>) => void | undefined)?.(e))}
                    onClick={(e) => {
                      e.stopPropagation()
                      // A finger zooms with a second tap at the same place (pinch.ts); one tap is for the bars.
                      if (touched.current) return tapOnce()
                      if (!pinched.current?.justDragged()) magnify(e.clientX, e.clientY)
                    }}
                  />
                )}
              {!by && small && <i ref={under} className="viewer-under" style={{ ...pictureBox(it, best(i)), backgroundImage: `url("${small}")` }} />}
            </Fragment>
          )
        })}
      </div>
      {items.length > 1 && (
        <>
          {/* Held, a key steps on through the pictures (own-press.ts). */}
          {has(-1) && <button className="lightbox-nav prev" data-key-repeat="" onClick={(e) => (stop(e), step(-1))} aria-label="Previous" title="Previous">
            <Icon name="back" size={24} />
          </button>}
          {has(1) && <button className="lightbox-nav next" data-key-repeat="" onClick={(e) => (stop(e), step(1))} aria-label="Next" title="Next">
            <Icon name="chevron" size={24} />
          </button>}
        </>
      )}
      {mobile && posted && <div className="lightbox-foot" onClick={stop}>
        {posted.avatar}
        <span className="lightbox-author" dir="auto">{posted.name}</span>
        <time className="num" dateTime={new Date(posted.at).toISOString()}>{stamp(posted.at)}</time>
        {posted.react && <button type="button" className="lightbox-react" onClick={e => { const at = (item.reel?.posted ? e.currentTarget : tiles ?? e.currentTarget).getBoundingClientRect(); closed(current.current); posted.react!(at) }}>
          <Icon name="smile" size={20} /> React
        </button>}
      </div>}
    </div>,
    document.body,
  )}{image.menu}</>
}

const stop = (e: { stopPropagation: () => void }) => e.stopPropagation()
/** Every film with controls: what played before it stops, how it runs is recorded, and it goes on when the hub is back. */
const alone = (e: React.SyntheticEvent<HTMLVideoElement>) => {
  if (e.currentTarget.paused) return
  playingFile(e.currentTarget)
  watchFilm(e.currentTarget)
  backWithHub(e.currentTarget)
}

/** Whether a player has a picture of its own to show. Until then its still stands behind it, as it shows not even its poster at once.
 *  `lost`: there is no player, and the next begins anew. */
function useShows(player: React.RefObject<HTMLVideoElement | null>, lost = false) {
  const [shows, setShows] = useState(false)
  useEffect(() => {
    if (lost) return setShows(false)
    const video = player.current!, first = video.requestVideoFrameCallback?.(() => setShows(true))
    return () => { if (first !== undefined) video.cancelVideoFrameCallback(first) }
  }, [player, lost])
  return shows
}

/** `stand`: its still, for one he has stepped to. `children`: the same, to stand behind it. */
/** `first`: what to show before it plays, for one that stands at its beginning. */
function ViewerVideo({ item, stand, first, children }: { item: Viewable; stand?: Stand; first?: string; children: ReactNode }) {
  const ref = useRef<HTMLVideoElement>(null)
  const shows = useShows(ref)
  const { src, lack, hear, making } = useFilm(item.url, item.width, () => ref.current)
  const [poster] = useState(() => stand?.src ?? (item.inline?.currentTime ? undefined : first))
  useLayoutEffect(() => {
    const viewer = ref.current!, inline = item.inline
    const owner = inline && inlinePlayers.get(inline)
    const position = owner && inline ? (inline.hasAttribute('src') ? snapshot(inline) : { ...owner }) : snapshot(viewer)
    const stop = playback(viewer, src, position, { autoPlay: playOnOpen(), poster })
    return () => {
      stop()
      // The tile can be off screen with no src, or its element reused for another file.
      if (owner && inline && inlinePlayers.get(inline) === owner) Object.assign(owner, position)
    }
  }, [item.inline, src])
  return <>
    {stand && !shows && children}
    <video ref={ref} controls onClick={stop} onPlay={alone} {...hear} style={lack === 'picture' ? { ...still(lack, item.url), width: item.width!, aspectRatio: `${item.width} / ${item.height}` } : pictureBox(item, stand)} />
    {lack ? <VideoFallback lack={lack} url={item.url} making={making} /> : <FilmWaits player={ref} />}
  </>
}

// What a player cannot give: the whole file, or only its picture. A film whose picture this app has no
// decoder for (H.264 in the Linux app, H.265 in many) loads without an error and plays its sound to an
// empty box. `width`: the hub knows it has a picture; a film of sound alone lacks nothing.
type Lack = 'file' | 'picture' | /** The hub is out of reach. */ 'away'
/** A video this device has just sent, from its own file until that cannot be read or shown: the hub's still and the film
 *  were on their way again for what had only now gone up, and its picture went out for as long as they took. */
function useOwnFilm(url: string) {
  const [lost, setLost] = useState<string>(), last = useRef<{ url: string; own: ReturnType<typeof sentFilm> }>(null)
  if (last.current?.url !== url) {
    // The same film at the hub's address by now: another still would have its player begin anew.
    const was = last.current?.own, now = sentFilm(url)
    last.current = { url, own: now?.film && now.film === was?.film ? was : now }
  }
  const { own } = last.current
  return { ...(lost !== url && own), shown: (e: React.SyntheticEvent<HTMLVideoElement>) => { if (own?.film) keepFrame(own.film, e.currentTarget) }, lose: () => { pictureLost(url); setLost(url) } }
}
/** What plays at `url`: the film, or once this app turned out to lack something for it, the hub's copy (`making`: how
 *  far that is). He asked for the film by playing it, so the copy starts by itself where he still has it on screen. */
function useFilm(url: string, width: number | null | undefined, player: () => HTMLVideoElement | null) {
  const own = useOwnFilm(url)
  const [found, setFound] = useState<{ src: string; lack: Lack | null }>({ src: url, lack: null })
  const { src: hub, making } = useVideoCopy(url, (at) => !own.film && found.src === at && found.lack !== null && found.lack !== 'away')
  const src = own.film ?? hub
  const gone = useHubGone()
  const set = (lack: Lack | null) => own.film && lack ? own.lose() : setFound((was) => (was.src === src && was.lack === lack ? was : { src, lack }))
  const look = (e: React.SyntheticEvent<HTMLVideoElement>) => set(width && !e.currentTarget.videoWidth ? 'picture' : null)
  useWhenBack(found.src === src && found.lack === 'away', () => { set(null); player()?.load() })
  const waits = making !== undefined, played = useRef(false)
  useEffect(() => {
    const video = player()
    if (!waits || !video) return
    played.current = !video.paused
    video.pause()
  }, [waits])
  // A player gets its address once it is on screen.
  const starts = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    if (src === url || !played.current) return
    played.current = false
    void e.currentTarget.play().catch(() => {})
  }
  return { src, still: own.still, making, lack: found.src === src ? found.lack : null, again: () => set(null), hear: { onError: () => set(gone ? 'away' : 'file'), onLoadStart: starts, onLoadedData: (e: React.SyntheticEvent<HTMLVideoElement>) => { own.shown(e); look(e) }, onResize: look } }
}
// The hub's still stands where the picture would. (A poster goes when the sound starts.)
const still = (lack: Lack | null, url: string): CSSProperties | undefined =>
  lack === 'picture' && url.startsWith('/attachments/') ? { background: `#000 url("${posterOf(url)}") center / contain no-repeat` } : undefined
export const posterOf = (url: string) => `${url}${url.includes('?') ? '&' : '?'}poster=1`

/** The machine's own player, where the app can call it. */
function useVideoPlayer(url: string) {
  const [opening, setOpening] = useState<'yes' | 'failed' | null>(null)
  const path = native && appCan('open-video') ? attachmentPath(url) : null
  const open = () => {
    setOpening('yes')
    void invoke('open_video', { path }).then(() => setOpening(null), () => setOpening('failed'))
  }
  return { opening, path, open }
}

/** A film he pressed Play on whose picture is still on its way. The browser's own ring goes once the length is known, and
 *  its button then offers Play again: on a slow line it looked stopped for as long as the film took to come. */
function FilmWaits({ player }: { player: React.RefObject<HTMLVideoElement | null> }) {
  const [on, setOn] = useState(false)
  useEffect(() => {
    const video = player.current
    if (!video) return
    let timer = 0
    const look = () => {
      window.clearTimeout(timer)
      if (video.paused || video.error || video.readyState !== HTMLMediaElement.HAVE_METADATA) return setOn(false)
      timer = window.setTimeout(() => setOn(true), 200)
    }
    const news = ['play', 'playing', 'pause', 'loadedmetadata', 'loadeddata', 'canplay', 'error', 'emptied', 'ended']
    for (const e of news) video.addEventListener(e, look)
    look()
    return () => { window.clearTimeout(timer); for (const e of news) video.removeEventListener(e, look) }
  }, [player])
  return on ? <span className="film-waits" role="status" aria-label="Loading the video"><SendMark size={24} done={false} /></span> : null
}

/** One that shows nothing yet, neither its still nor a picture of its own: the V, as for a picture that is opened. Before it has said
 *  how long it is there is nothing to press either, and a player's own ring would turn round the V. A phone does not fetch the
 *  first picture by itself: it stops there, and shows its own button. */
function useOpens(player: React.RefObject<HTMLVideoElement | null>, off: boolean) {
  const [on, setOn] = useState<'nothing' | 'length' | false>(false)
  useEffect(() => {
    const video = player.current
    if (!video || off) return setOn(false)
    const look = () => setOn(!video.error && video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA && video.networkState === HTMLMediaElement.NETWORK_LOADING && (video.readyState ? 'length' : 'nothing'))
    const news = ['loadstart', 'progress', 'loadedmetadata', 'loadeddata', 'suspend', 'error', 'emptied', 'play']
    for (const e of news) video.addEventListener(e, look)
    look()
    return () => { for (const e of news) video.removeEventListener(e, look) }
  }, [player, off])
  return on
}

/** The still of a film in a chat is kept on the device as a picture's small copy is, and stands there with no hub in reach. */
function useKeptStill(url: string) {
  const gone = useHubGone(), id = attachmentId(url), [kept, setKept] = useState<string>()
  useEffect(() => {
    if (!id) return
    if (!gone) return keepPreview(id, posterOf(url), 1)
    let over = false
    void previewsRead().then(() => (over ? null : readPreview(id))).then((src) => { if (src) over ? URL.revokeObjectURL(src) : setKept(src) })
    return () => { over = true }
  }, [id, gone])
  useEffect(() => (kept ? () => URL.revokeObjectURL(kept) : undefined), [kept])
  return gone ? kept : undefined
}

/** `name`: offer the file too, where nothing beside it does. */
function VideoFallback({ lack, url, name, making }: { lack: Lack; url: string; name?: string; making?: number }) {
  const { opening, path, open } = useVideoPlayer(url)
  if (lack === 'away') return <div className="video-fallback" role="status" onClick={stop}>{notHere('This video is')}</div>
  return <div className="video-fallback" role="status" onClick={stop}>
    {opening === 'failed' ? 'Unable to open it.' : making !== undefined ? <WaitLine part={making}>Getting the video ready</WaitLine> : lack === 'picture' ? 'Only the sound plays here.' : 'Unable to play video.'}
    {path && opening !== 'failed' ? <> <button type="button" onClick={open} disabled={opening === 'yes'}><WaitsLink on={opening === 'yes'} failed={null}>Open in video player</WaitsLink></button></>
      : name && <> <a href={url} download={name}>Download</a></>}
  </div>
}

/** A video in the Workspace. One that cannot be read says so in its place: the player's own mark would turn for ever.
 *  `stand`: its still, where that is ready. */
export function PlainVideo({ a, url, player, stand }: { a: Attachment; url: string; player: React.RefObject<HTMLVideoElement>; stand?: string }) {
  const { src, lack, hear, making, again } = useFilm(url, a.width, () => player.current)
  const { opening, path, open } = useVideoPlayer(url)
  const lost = lack === 'file' && making === undefined
  const shows = useShows(player, lost)
  const opens = useOpens(player, Boolean(lost || lack || stand || shows))
  useWhenBack(lost, again)
  if (lost) return <NotLoaded retry={again} actions={path && opening !== 'failed' ? [{ label: 'Open in video player', run: open, disabled: opening === 'yes' }] : []}>Couldn't play this video.</NotLoaded>
  return <div className="plain-video">
    {stand && !shows && <img className="look-still" src={stand} alt="" decoding="sync" />}
    <video ref={player} className="look-media" src={src} poster={shows ? undefined : stand} controls={opens !== 'nothing'} preload="metadata" onPlay={alone} {...hear} style={still(lack, url)} />
    {lack ? <VideoFallback lack={lack} url={url} making={making} /> : <><FilmWaits player={player} />{opens && <PageWaits label="Loading the video" />}</>}
  </div>
}

// --- images

// A covered picture is asked for by its id alone: neither its address nor the reply has its name, and the hub gives
// only its own small copy so, never the original. An address of another kind stays as it is.
const NAMED = /^\/attachments\/(\d+)\/[^/?#]+/
const coveredUrl = (url: string) => { const id = NAMED.exec(url)?.[1]; return id ? `/attachments/${id}` : url }
const BY_ID = /^\/attachments\/\d+$/

// A covered video is its still, by id: no player and nothing of the film before he asks. Without a still it is dark.
function CoveredStill({ url }: { url: string }) {
  const [failed, setFailed] = useFailed()
  return NAMED.test(url) && !failed ? <img className="covered-still" src={`${coveredUrl(url)}?poster=1`} alt="" draggable={false} decoding="async" onError={() => setFailed(true)} /> : <span className="covered-still" />
}

// Message images ask the hub for a copy about as wide as they show: an original photo
// decodes to tens of megabytes. The lightbox still opens the original.
export function previewUrl(url: string, width: number | null | undefined, shownWidth: number) {
  const want = previewSize(Math.ceil(shownWidth * (window.devicePixelRatio || 1))) ?? 1920
  if (BY_ID.test(url)) return `${url}?width=${want}`
  if (!url.startsWith('/attachments/') || (width && width <= want)) return url
  return `${url}${url.includes('?') ? '&' : '?'}width=${want}`
}

// The picture's own width in an address from previewUrl; the original has no bound.
const previewOf = (src: string) => ({ file: src.split('?')[0]!, width: Number(/[?&]width=(\d+)/.exec(src)?.[1] ?? Infinity) })

// A picture not yet loaded is marked until it is, so the stylesheet can fade it in. One already
// there (from the cache) is never marked: it is simply shown.
// Nor is one that came at once, from the same place: the browser says only in its next frame that it had it.
const AT_ONCE = 100
const noFade = (img: HTMLImageElement) => {
  img.style.transition = 'none'
  requestAnimationFrame(() => requestAnimationFrame(() => img.style.removeProperty('transition')))
}
function fadeIn(img: HTMLImageElement | null, asked: () => number) {
  // Before visibility and sizing run, a sourceless img reports complete. Hide it from
  // its first paint so setting src cannot start a backwards transition from opaque.
  if (!img || (img.hasAttribute('src') && img.complete) || 'loading' in img.dataset) return
  img.dataset['loading'] = ''
  const done = () => {
    if (performance.now() - asked() < AT_ONCE) noFade(img)
    delete img.dataset['loading']
  }
  img.addEventListener('load', done, { once: true })
  img.addEventListener('error', done, { once: true })
}

// Keep the element (its place, focus and accessible name), not the decoder or decoded bitmap.
// `near`: a screen before it comes into view, so a picture is there when he scrolls to it. A player
// holds a decoder, so it waits until it is in view.
const visibility = new WeakMap<Element, (visible: boolean, entry: IntersectionObserverEntry) => void>()
const observers: { near?: IntersectionObserver; shown?: IntersectionObserver } = {}
// Made out here: made within `watch` it would hold the first element watched, and its whole chat, for good.
// The margin is the scroller's (scrollMargin): the page itself does not scroll. A browser without it waits for the view.
const observerOf = (at: 'near' | 'shown') => (observers[at] ??= new IntersectionObserver(entries => {
  for (const e of entries) visibility.get(e.target)?.(e.isIntersecting, e)
}, at === 'near' ? { scrollMargin: '100% 0px' } as IntersectionObserverInit : undefined))
function watch(el: Element, change: (visible: boolean, entry: IntersectionObserverEntry) => void, near = false) {
  const observer = observerOf(near ? 'near' : 'shown')
  visibility.set(el, change)
  observer.observe(el)
  return () => {
    visibility.delete(el)
    observer.unobserve(el)
  }
}

// A covered chat still intersects the viewport. Only observe foreground changes for videos
// in view; a long history of unloaded players needs no listeners or DOM scans.
const viewers = new Set<HTMLElement>()
const players = new Set<() => void>()
const refreshPlayers = () => { for (const refresh of players) refresh() }
const snapshot = (video: HTMLVideoElement) => ({
  time: video.ended ? 0 : video.currentTime, rate: video.playbackRate, muted: video.muted, volume: video.volume,
})
type Position = ReturnType<typeof snapshot>
const inlinePlayers = new WeakMap<HTMLVideoElement, Position>()
// Where each chat video was left, by the file it plays (a renewed address is the same file), so a
// row drawn again, or one whose address was renewed, starts there. Keep the newest 100 for this viewer.
const places = new Map<string, number>()
store.onViewerChange(() => places.clear())
const placeOf = (src: string) => src.split('#')[0]!.split('?')[0]!

// One of unknown size is as large as its still or its picture, and both go as the player lets go of the film: it keeps the
// box it was drawn in, as one of known size has its own. 2 to 1 is the browser's box for a player that shows nothing yet.
function holdBox(video: HTMLVideoElement) {
  const tile = video.closest<HTMLElement>('.video-attachment'), box = tile ?? video
  if (box.style.aspectRatio) return
  if (!tile) {
    if (video.videoWidth) [video.width, video.height] = [video.videoWidth, video.videoHeight]
    return
  }
  const { offsetWidth: width, offsetHeight: height } = video
  if (!width || !height || (!video.videoWidth && width === height * 2)) return
  tile.style.width = `${width}px`
  tile.style.aspectRatio = `${width} / ${height}`
}

type PlaybackOptions = { autoPlay?: boolean; poster?: string; firstFrame?: boolean }

/** Puts a still on a player, also one it had before. WebKit keeps the last one as it is taken off, and draws nothing for that
 *  address again; with another between it does, and asks anew for one that did not come. What stands there stays in sight. */
const putStill = (video: HTMLVideoElement, still: string) => {
  video.poster = 'data:,'
  video.poster = still
}

function playback(video: HTMLVideoElement, src: string, position: Position, { autoPlay = false, poster, firstFrame }: PlaybackOptions) {
  const viewer = video.closest('.lightbox')
  const pane = video.closest('.app > section, .app > .sidebar')
  const root = video.closest('#root')
  const lazy = video.preload === 'none'
  let start = autoPlay
  // A GIF holds while the window is not the one in use, as the app's other endless motion does
  // (still.ts), and goes on from there.
  // `due`: it is to play and does not yet: held, or still loading as a chat comes and goes.
  let due = false
  // Whether it may have fetched any of the film since it got its address.
  let fetched = false
  const began = () => {
    fetched = true
    if (!video.paused) due = false
  }
  const unused = () => autoPlay && video.loop && !document.hasFocus()
  const hold = () => {
    if (!video.hasAttribute('src')) return
    if (unused()) {
      if (video.paused && !due) return
      due = true
      video.autoplay = false
      video.pause()
    } else if (due) {
      void video.play().catch(() => {})
    }
  }
  const release = () => {
    if (!video.hasAttribute('src')) return
    // One just paused in the Linux app has its place and nothing read yet.
    if ((video.readyState || video.currentTime) && !video.error) Object.assign(position, snapshot(video))
    // Returning to a row must not restart a recording, a paused animation or a dismissed viewer.
    start = autoPlay && video.loop && (!video.paused || due)
    due = false
    if (!viewer) holdBox(video)
    // One that waits as a still holds nothing. Emptied all the same, WebKit fetches the film with its next address, `preload` or not.
    const holds = fetched || video.readyState || video.error
    // load() stops it. Not pause() before that: of a film that plays, it can stop the whole page in the Linux app (linux-media.ts).
    if (!holds) video.pause()
    video.removeAttribute('src')
    video.removeAttribute('poster')
    if (holds) video.load()
  }
  const refresh = () => {
    if (document.hidden || !video.isConnected || root?.hasAttribute('aria-hidden') || pane?.matches('[inert], [aria-hidden="true"]') ||
        (viewers.size && Array.from(viewers).at(-1) !== viewer)) return release()
    if (video.hasAttribute('src')) return
    const opens = stillOpens(video)
    if (opens) return void opens.then(() => { if (players.has(refresh)) refresh() })
    // A lazy player can report the saved time without decoding it and stall on
    // Play in WebKit. Load the paused frame for a return, but only a still at first.
    if (lazy) video.preload = position.time ? 'metadata' : 'none'
    if (poster && !(lazy && position.time)) putStill(video, poster)
    due = start
    video.autoplay = start && !unused()
    video.muted = position.muted
    video.volume = position.volume
    video.defaultPlaybackRate = video.playbackRate = position.rate
    fetched = video.preload !== 'none'
    // WebKit applies a media fragment after the initial seek. Only ask for a poster
    // frame on a fresh start, and never append it to a fragment the source supplied.
    video.src = firstFrame && !position.time && !src.includes('#') ? `${src}#t=0.1` : src
    if (position.time) video.currentTime = position.time
  }
  let cover: MutationObserver | undefined
  const enter = () => {
    players.add(refresh)
    if (!cover && (pane || root)) {
      cover = new MutationObserver(refresh)
      if (pane) cover.observe(pane, { attributeFilter: ['aria-hidden', 'inert'] })
      if (root) cover.observe(root, { attributeFilter: ['aria-hidden'] })
    }
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('pagehide', release)
    window.addEventListener('pageshow', refresh)
    if (autoPlay) for (const e of ['focus', 'blur']) window.addEventListener(e, hold)
    video.addEventListener('play', began)
    refresh()
  }
  const leave = () => {
    players.delete(refresh)
    cover?.disconnect()
    cover = undefined
    document.removeEventListener('visibilitychange', refresh)
    window.removeEventListener('pagehide', release)
    window.removeEventListener('pageshow', refresh)
    for (const e of ['focus', 'blur']) window.removeEventListener(e, hold)
    video.removeEventListener('play', began)
    release()
  }
  if (viewer) { enter(); return leave }
  const unwatch = watch(video, visible => visible ? enter() : leave())
  return () => { unwatch(); leave() }
}

/** The browser's own player takes a press on the picture only once it has read the film, and one that waits as a still has
 *  read nothing: the press starts it, not only the small button in the corner. */
const startsAt = (e: React.MouseEvent<HTMLVideoElement>) => {
  const film = e.currentTarget
  if (film.paused && !film.readyState && !film.error) void film.play().catch(() => {})
}

export function InlineVideo({ src, poster, autoPlay, firstFrame, ...props }: VideoHTMLAttributes<HTMLVideoElement> & PlaybackOptions) {
  // Even metadata can allocate an entire hardware decoder. A visible, unplayed recording
  // needs only the hub's cached still; the native controls load the stream on play.
  if (!autoPlay && src?.startsWith('/attachments/')) {
    const file = src.split('#')[0]!
    poster ??= posterOf(file)
    props.preload = 'none'
  }
  const ref = useRef<HTMLVideoElement>(null)
  useLayoutEffect(() => {
    const video = ref.current!
    if (!src) return
    const current = store.viewerGuard()
    const key = placeOf(src)
    const position = { ...snapshot(video), time: autoPlay ? 0 : places.get(key) ?? 0 }
    inlinePlayers.set(video, position)
    const stop = playback(video, src, position, { autoPlay, poster, firstFrame })
    // A video that would not load while the hub was away loads again once it is back.
    const again = onReconnect(() => {
      if (!current() || !video.hasAttribute('src')) return
      if (video.error) {
        video.preload = 'metadata'
        video.load()
      } else if (poster && video.hasAttribute('poster') && !video.readyState) putStill(video, poster)
    })
    return () => {
      again(); inlinePlayers.delete(video); stop()
      // The old row can unmount after the viewer change has cleared the map.
      if (autoPlay || !current()) return
      places.delete(key)
      if (position.time) places.set(key, position.time)
      if (places.size > 100) places.delete(places.keys().next().value!)
    }
  }, [src, poster, autoPlay, firstFrame])
  return props.controls ? <><video ref={ref} onPlay={alone} onClick={startsAt} {...props} /><FilmWaits player={ref} /></> : <video ref={ref} {...props} />
}

// The small copy of a picture for this device to keep: the hub's address of it, by its id alone, and how wide it is. Never the
// address the picture is drawn from: a browser has one thing under an address, and once it has the bytes from there it has the
// picture no longer. What opens from it (the viewer, the editor) stood empty then until it had come once more.
const copyOf = (id: string, src: string, shown: number): [string, number] => {
  const { width } = previewOf(src)
  const want = width < Infinity ? width : (previewSize(Math.ceil((shown || 550) * (window.devicePixelRatio || 1))) ?? 1920)
  return [`/attachments/${id}?width=${want}`, want]
}
/** The device's copy is drawn: with no hub in reach whatever it has, else one as good as the hub's own. */
const standsIn = (id: string, src: string) => {
  const { width } = previewOf(src)
  return hasPreview(id, 1) && (!store.data.online || store.data.keptAt !== undefined || (width < Infinity && hasPreview(id, width)))
}

// The pictures seen last, by their address (never by the file alone: a covered one is drawn from an address without its
// name, and shown from one with it), held as they were drawn: given the same address again, a browser that still has the
// picture shows it in that very frame. So a chat opened again, or slid back in, has its pictures from its first frame.
// Bounded by what they take once decoded; `rest`: those of a chat beside the window or under another, let go of with it.
const SEEN_PIXELS = 8_000_000
type Seen = { src: string; hub: string; hold: HTMLImageElement; rest: Set<() => void> }
const seen = new Map<string, Seen>()
const blobOf = (src: string) => (src.startsWith('blob:') ? src.split('#')[0]! : '')
function unsee(file: string) {
  const was = seen.get(file)
  if (!was) return
  seen.delete(file)
  if (blobOf(was.src)) URL.revokeObjectURL(blobOf(was.src))
  for (const letGo of was.rest) letGo()
}
function see(file: string, src: string, hub: string) {
  const was = seen.get(file)
  if (was && previewOf(was.hub).width > previewOf(hub).width) return
  if (was?.src !== src) unsee(file)
  const now = was?.src === src ? was : { src, hub, hold: new Image(), rest: new Set<() => void>() }
  now.hold.src = src
  seen.delete(file)
  seen.set(file, now)
  let pixels = 0
  for (const [other, { hold }] of [...seen].reverse()) {
    pixels += hold.naturalWidth * hold.naturalHeight
    if (pixels > SEEN_PIXELS && other !== file) unsee(other)
  }
}
store.onViewerChange(() => { for (const file of [...seen.keys()]) unsee(file) })

const TURNS = 3
export function Thumbnail({ url, width, alt, style, onLoad, onError, intrinsic, draggable }: {
  url: string; width?: number | null; alt: string; style?: CSSProperties; intrinsic?: boolean; draggable?: boolean
  onLoad?: React.ReactEventHandler<HTMLImageElement>; onError?: () => void
}) {
  // Its address as the element is made: given later, the picture would start from see-through.
  const stood = useMemo(() => (url.startsWith('blob:') || sentPicture(url) ? undefined : seen.get(previewOf(url).file)?.src), [url])
  const ref = useRef<HTMLImageElement>(null)
  const onErrorNow = useRef(onError)
  onErrorNow.current = onError
  const redraw = useRef(() => {}), lost = useRef<() => boolean>(() => false), again = useRef<() => boolean>(() => false)
  useLayoutEffect(() => {
    const img = ref.current!, id = attachmentId(url), { file } = previewOf(url)
    // The hub's address of what it shows, also when that is the device's own copy (kept-previews.ts).
    let blob = '', wanted = '', reading = '', tried = '', since = performance.now()
    const letGo = () => { if (blob && blobOf(seen.get(file)?.src ?? '') !== blob) URL.revokeObjectURL(blob); blob = '' }
    const keep = (src: string) => { if (id) keepPreview(id, ...copyOf(id, src, img.clientWidth)) }
    const fromDevice = (src: string) => (reading = src, readPreview(id!)).then((kept) => {
      if (reading === src) reading = ''
      if (wanted !== src) return void (kept && URL.revokeObjectURL(kept))
      letGo()
      if (kept) blob = kept
      img.src = kept ? `${kept}#${src}` : src
    })
    const fromSeen = (src?: string) => {
      const was = seen.get(file)
      if (!was || (src && (previewOf(was.hub).width < previewOf(src).width || (blobOf(was.src) && !standsIn(id!, src))))) return false
      letGo()
      blob = blobOf(was.src)
      wanted = src ?? was.hub
      if (img.getAttribute('src') === was.src) return true
      img.decoding = 'sync'
      img.src = was.src
      if (img.complete) noFade(img)
      return true
    }
    const drawn = () => {
      const src = img.getAttribute('src')
      if (id && src && img.naturalWidth && (src === wanted || src === seen.get(file)?.src || (blob && blobOf(src) === blob))) see(file, src, seen.get(file)?.src === src ? seen.get(file)!.hub : wanted)
    }
    img.addEventListener('load', drawn)
    const draw = (src: string) => {
      if (wanted !== src) since = performance.now()
      wanted = src
      tried = ''
      if (fromSeen(src)) return
      img.decoding = 'async'
      if (id && standsIn(id, src)) return void fromDevice(src)
      letGo()
      if (img.getAttribute('src') !== src) img.src = src
      img.addEventListener('load', () => { if (wanted === src) keep(src) }, { once: true })
    }
    // The hub is back: its own in place of a copy that only stood in for it. It is away, or what is kept is known only
    // now: the copy in place of what will not come.
    redraw.current = () => {
      if (!id || !wanted || reading === wanted) return
      const stands = standsIn(id, wanted)
      if (blob ? !stands : stands && !(img.complete && img.naturalWidth)) draw(wanted)
    }
    // The hub's own would not load, or the copy: the other one, once.
    lost.current = () => {
      if (!id || !wanted || tried === wanted || !(blob || hasPreview(id, 1))) return false
      tried = wanted
      if (blob) { letGo(); img.src = wanted } else void fromDevice(wanted)
      return true
    }
    // It got no further than a line that others fill: asked for as any question is (fetchFile), and drawn once the line has room.
    let turns = 0
    again.current = () => {
      const src = img.getAttribute('src')
      if (!src?.startsWith('/') || turns >= TURNS) return false
      turns++
      const still = () => shown && img.getAttribute('src') === src
      const over = () => { if (still()) onErrorNow.current?.() }
      void fetchFile(src, { method: 'HEAD' }).then((r) => {
        if (!r.ok) return over()
        if (!still()) return
        // The same address again is no new question to WebKit.
        img.removeAttribute('src')
        img.src = src
      }, over)
      return true
    }
    let shown = true
    void previewsRead().then(() => { if (shown) redraw.current() })
    // A picture this device has just sent shows from its file until the hub's copy is there, never grey.
    let asked = ''
    const show = (src: string) => {
      const file = sentPicture(url)
      if (!file) return draw(src)
      if (!img.hasAttribute('src')) img.src = file
      if (asked === src) return
      asked = src
      const hub = new Image()
      hub.src = src
      void hub.decode().then(() => {
        if (asked !== src) return
        img.src = src
        hubShown(url)
        keep(src)
      }, () => { /* the file's stays */ })
    }
    if (stood && img.getAttribute('src') === stood) fromSeen()
    fadeIn(img, () => since)
    if (intrinsic) {
      if (sentPicture(url)) show(previewUrl(url, width, 550))
      else draw(previewUrl(url, width, 550))
      return () => { shown = false; asked = wanted = ''; img.removeEventListener('load', drawn); letGo() }
    }
    const resize = new ResizeObserver(() => {
      const w = img.clientWidth
      if (!w) return
      const src = previewUrl(url, width, w)
      const now = wanted || img.getAttribute('src')
      if (now === src) return
      const next = previewOf(src)
      const had = now && !(img.complete && !img.naturalWidth) ? previewOf(now) : null
      // The same picture, drawn smaller: the copy it has does. Drawn larger: that copy stays until the sharper one is there.
      if (had?.file === next.file && had!.width >= next.width) return
      show(src)
      if (had?.file !== next.file) fadeIn(img, () => since)
    })
    const leave = () => {
      asked = wanted = ''
      resize.disconnect()
      img.removeAttribute('src')
      letGo()
    }
    let rests: Set<() => void> | undefined
    const unwatch = watch(img, (visible, { boundingClientRect: at }) => {
      rests?.delete(leave)
      rests = undefined
      if (visible) return resize.observe(img)
      // Its chat lies beside the window, to slide in or gone under the list: not a picture he scrolled away from.
      const beside = !at.width || at.right <= 0 || at.left >= window.innerWidth || img.closest('[data-covered]')
      const was = beside ? seen.get(file) : undefined
      if (was && was.src === img.getAttribute('src')) (rests = was.rest).add(leave)
      else leave()
    }, true)
    return () => { shown = false; asked = wanted = ''; rests?.delete(leave); img.removeEventListener('load', drawn); resize.disconnect(); unwatch(); letGo() }
  }, [url, width, intrinsic])
  // A hub in reach has not told its state yet: what is shown is still the device's (standsIn).
  const here = useStore((d) => d.online && d.keptAt === undefined)
  useEffect(() => redraw.current(), [here])
  const failed = () => {
    // Its file cannot be read any more, or not drawn here: the hub's copy.
    const img = ref.current
    if (!img || !sentPicture(url) || img.getAttribute('src') !== sentPicture(url)) return lost.current() || again.current() ? undefined : onError?.()
    pictureLost(url)
    img.src = previewUrl(url, width, img.clientWidth || 550)
  }
  // Unknown single-image sizes need an intrinsic size before they have a box to observe. The first address for
  // as long as `url` is the same: what it shows from then on is set above.
  const id = attachmentId(url)
  const first = useMemo(() => (url.startsWith('blob:') ? url : sentPicture(url) ?? stood ?? (intrinsic && !(id && standsIn(id, previewUrl(url, width, 550))) ? previewUrl(url, width, 550) : undefined)), [url, intrinsic])
  return <img ref={ref} src={first} alt={alt} style={style} decoding={stood ? 'sync' : 'async'} loading={intrinsic ? 'lazy' : undefined} draggable={draggable} onLoad={onLoad} onError={failed} />
}

function MediaCell({ item, onReveal, onOpen, fit, onWorkspace, onDraw }: { onDraw?: Posted['draw']; item: Viewable; onReveal?: () => void; onOpen: () => void; fit?: { maxW: number; maxH: number }; onWorkspace?: () => void }) {
  const shown = !onReveal
  const [failed, setFailed] = useFailed()
  // Covered, one the hub has no small copy of is a dark cell: not a failure of what he has not asked for.
  const [blank, setBlank] = useFailed()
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
  const upload = useSendingFile(item.upload)
  const kept = useOwnFilm(item.url)
  const cell = useRef<HTMLDivElement>(null)
  const image = useImageMenu(shown && !item.video && !item.upload ? item : null, { show: onWorkspace, draw: onDraw && (() => onDraw({ ...item, seen: cell.current?.querySelector('img')?.currentSrc })) })
  const description = shown && !item.video ? item.alt?.trim() || undefined : undefined
  const actions = image.open && <button type="button" className="icon-button image-actions desk-only" aria-haspopup="menu" aria-label="Image actions" title="Image actions" onClick={image.open}><Icon name="more" /></button>
  if (failed && shown)
    return (
      <div ref={errorSeen} data-n={item.n || undefined} className="media-cell failed" style={style}>
        <a href={item.url} target="_blank" rel="noreferrer noopener" title={item.name} aria-description={description} {...image.press}>
          <Icon name="image" size={28} />
          <span dir="auto">{item.name}</span>
        </a>
        {item.fileId && <UploadMark id={item.fileId} file={upload} name={item.name} />}
        {description && <ImageDescription text={description} />}
        {actions}
        {image.menu}
      </div>
    )
  return (
    <div ref={cell} data-n={item.n || undefined} className={`media-cell${fit ? ' single' : ''}${shown ? '' : ' spoiler'}${upload?.error ? ' upload-failed' : ''}${upSince(item.fileId) === undefined ? '' : ' up'}`} style={style} data-small={fit && !item.video && Number(style?.width) < 96 ? '' : undefined} data-picture={shown && !item.video && !item.upload ? item.url : undefined}>
      <button className="media-open" onClick={onReveal ?? onOpen} aria-label={shown ? `Open ${item.name}` : 'Show spoiler'} aria-description={description} {...image.press}>
        {item.tint && shown && !item.video && (!fit || style) && <span className="media-tint" aria-hidden="true" style={{ ...cap, backgroundImage: `url("data:image/webp;base64,${item.tint}")` }} />}
        {item.video ? shown ? kept.still && !kept.film ? <img src={kept.still} alt="" onError={kept.lose} /> : <InlineVideo src={kept.film ?? item.url} poster={kept.still} onLoadedData={kept.shown} onError={kept.film ? kept.lose : undefined} firstFrame muted playsInline preload="metadata" /> : <CoveredStill url={item.url} /> : !shown && blank ? <span className="covered-still" /> : <Thumbnail url={shown ? item.url : coveredUrl(item.url)} draggable={shown ? undefined : false} width={item.width} intrinsic={!!fit && !style} alt={shown ? item.alt?.trim() || item.name : ''} style={cap} onLoad={fit || own ? undefined : (e) => setLoaded({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })} onError={() => (shown ? setFailed : setBlank)(true)} />}
        {item.video && shown && (
          <span className="media-play">
            <Icon name="play" size={20} />
          </span>
        )}
      </button>
      {item.fileId && <UploadMark id={item.fileId} file={upload} name={shownFileName({ filename: item.name, spoiler: !shown })} />}
      {!shown && <span className="spoiler-pill">Spoiler</span>}
      {shown && !item.video && item.alt?.trim() && <ImageDescription text={item.alt} />}
      {shown && onWorkspace && <WorkspaceButton run={onWorkspace} />}
      {actions}
      {image.menu}
    </div>
  )
}

// How long a tick stands on a file that has just come up (tick-up, media.css).
const TICK_MS = 850
/** Since when a file has been up, while its tick still stands. */
function useJustUp(id: string | undefined) {
  const since = upSince(id), [, over] = useState(0)
  const left = since === undefined || reducedMotion() ? 0 : since + TICK_MS - performance.now()
  useEffect(() => {
    if (left <= 0) return
    const timer = window.setTimeout(() => over((n) => n + 1), left)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [since])
  return left > 0 ? since : undefined
}
// How one file of a message going up stands: a ring filling, which becomes a tick once the hub has it, or the mark
// of a failed one. The message's line has the words, Retry and Cancel.
function UploadMark({ id, file, name }: { id: string; file: DraftFile | undefined; name: string }) {
  const since = useJustUp(id)
  if (since !== undefined) return <UploadTick key={since} since={since} />
  if (!file || file.attachment) return null
  if (file.error) return <i className="failed-mark" aria-label={`${name} was not uploaded`} role="img">!</i>
  if (file.waiting) return null
  const part = file.progress ?? 0
  return (
    <span className="upload-progress known tile-upload" role="progressbar" aria-label={`Uploading ${name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(part * 100)}>
      <SendMark size={22} progress={part} done={false} />
    </span>
  )
}
// Drawn anew with its row, it goes on from where it was.
function UploadTick({ since }: { since: number }) {
  const [delay] = useState(() => `${Math.round(since - performance.now())}ms`)
  return <span className="upload-progress tile-upload ticked" aria-hidden="true" style={{ '--since': delay } as CSSProperties}><SendMark size={22} done /></span>
}
// A file of such a message that is no picture, or whose picture this window does not have.
function UploadRow({ a }: { a: Attachment }) {
  const file = useSendingFile(a.id), name = shownFileName(a)
  return (
    <div className="file-box">
      <div className="file-row">
        <FileGlyph kind={kindOf(a) === 'audio' ? 'audio' : 'file'} />
        <div className="file-meta">
          <span className="file-link" dir="auto" title={name}>{name}</span>
          {a.size > 0 && <span className="file-bytes num">{bytes(a.size)}</span>}
        </div>
        <UploadMark id={a.id} file={file} name={name} />
      </div>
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

export function Mosaic({ items, spoilers, onOpen, single = { maxW: 550, maxH: 350 }, onWorkspace, onDraw }: { onDraw?: Posted['draw']; items: Viewable[]; spoilers: boolean[]; onOpen: (index: number, visible: Viewable[]) => void; single?: { maxW: number; maxH: number }; /** "Open in Workspace" on the pictures that can. */ onWorkspace?: (index: number) => (() => void) | undefined }) {
  // Paging from a neighbouring picture must not disclose a spoiler or its text.
  const [revealed, setRevealed] = useState<Record<number, string>>({})
  const visible = (item: Viewable, i: number) => !spoilers[i] || revealed[i] === item.url
  const cell = (i: number) => {
    const item = items[i]!
    const open = () => {
      const gallery = items.filter(visible)
      onOpen(gallery.indexOf(item), gallery)
    }
    return <MediaCell key={`${i}-${item.url}`} item={item} fit={items.length === 1 ? single : undefined}
      onReveal={visible(item, i) ? undefined : () => setRevealed(r => ({ ...r, [i]: item.url }))}
      onOpen={open} onWorkspace={onWorkspace?.(i)} onDraw={onDraw} />
  }
  if (items.length === 1) return cell(0)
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
function WorkspaceButton({ run }: { run: () => void }) {
  return (
    <button className="icon-button open-in-workspace" data-opens-workspace="" onClick={run} aria-label="Open in Workspace" title="Open in Workspace">
      <Icon name="sidebar" />
    </button>
  )
}
const workspaceRun = (a: Attachment) => (showsInWorkspace(a) ? () => openInWorkspace(a.id) : undefined)

// A sheet with a folded corner; on a phone and an iPad a square with three lines, as Discord has each.
export function FileGlyph({ kind }: { kind: string }) {
  const lines = useMobile()
  return (
    <span className={`file-glyph ${kind}`} aria-hidden="true">
      {lines ? (
        <svg width="32" height="32" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd">
          <path d="M4 0h16a4 4 0 0 1 4 4v16a4 4 0 0 1-4 4H4a4 4 0 0 1-4-4V4a4 4 0 0 1 4-4zM4.5 4.25a1.25 1.25 0 0 0 0 2.5h6.25a1.25 1.25 0 0 0 0-2.5zM4.5 10.5a1.25 1.25 0 0 0 0 2.5h15a1.25 1.25 0 0 0 0-2.5zM4.5 16.75a1.25 1.25 0 0 0 0 2.5h15a1.25 1.25 0 0 0 0-2.5z" />
        </svg>
      ) : (
        <svg width="30" height="40" viewBox="0 0 24 32" fill="currentColor">
          <path d="M4.6.6h8.3v6.9a2.6 2.6 0 0 0 2.6 2.6h6.9v18.3a3 3 0 0 1-3 3H4.6a3 3 0 0 1-3-3V3.6a3 3 0 0 1 3-3zM14.9 1.1l7 7h-5.8a1.2 1.2 0 0 1-1.2-1.2z" />
        </svg>
      )}
    </span>
  )
}

// Where the agent asked him to look at something it published: a file's row, with Open in its place.
// Nothing opens by itself; Open shows the version the card names in the thread's Workspace.
export function WorkspaceCard({ threadId, item, v, kind, title }: { threadId: string; item: string; v: number; kind: 'html' | 'doc' | 'site' | 'email'; title: string }) {
  const open = () => openItemInWorkspace(threadId, item, v)
  const guest = useGuest()
  return (
    <div className="file-box ws-card">
      <div className="file-row">
        <FileGlyph kind={kind === 'html' ? 'page' : 'file'} />
        <div className="file-meta">
          {guest ? <span className="file-link" dir="auto">{title}</span> : <button className="file-link" dir="auto" data-opens-workspace="" onClick={open} title={title}>
            {title}
          </button>}
          <span className="file-bytes num">
            {kind === 'email' ? 'Email' : kind === 'html' ? 'Page' : 'Document'} in the Workspace{v > 1 ? `\u00a0· version\u00a0${v}` : ''}
          </span>
        </div>
        {!guest && <button className="button ws-card-open" data-opens-workspace="" onClick={open}>
          Open
        </button>}
      </div>
    </div>
  )
}

// A file the Workspace can show (a PDF, a table, Markdown) opens there when its name is chosen, in
// this thread; any other file's name is its link. Download stays beside it either way.
function FileRow({ a, kind = 'file', children }: { a: Attachment; kind?: string; children?: ReactNode }) {
  const run = workspaceRun(a), shown = useGuest() ? undefined : run
  const { press, menu } = useFileMenu(a.url, a.filename, shown, fileWords(a))
  return (
    <div className="file-row" {...press}>
      <FileGlyph kind={kind} />
      <div className="file-meta">
        {shown ? (
          <button type="button" className="file-link" dir="auto" data-opens-workspace="" {...press} onClick={shown} title={a.filename}>
            {a.filename}
          </button>
        ) : (
          <a className="file-link" dir="auto" {...press} href={a.url} target="_blank" rel="noreferrer noopener" title={a.filename}>
            {a.filename}
          </a>
        )}
        <span className="file-bytes num">{bytes(a.size)}</span>
      </div>
      {children}
      {shown && <WorkspaceButton run={shown} />}
      <a className="icon-button file-download" href={a.url} download={a.filename} aria-label={`Download ${a.filename}`} title="Download">
        <Icon name="download" />
      </a>
      {menu}
    </div>
  )
}

function AudioAttachment({ a }: { a: Attachment }) {
  return (
    <div className="file-box audio">
      <FileRow a={a} kind="audio" />
      <AudioPlayer url={a.url} name={a.filename} />
    </div>
  )
}

const PREVIEW_LINES = 6
const NO_CTX: MarkdownContext = { userName: () => null, channelName: () => null }

class Unread extends Error {}
const NOT_LOADED = 'Could not load this file.'
/** A text file's words, whole; an `Unread` says why there are none. */
export async function fileText(a: Attachment, signal?: AbortSignal) {
  const response = await wholeFile(a.url, { redirect: 'error', cache: 'no-store', signal })
  const data = response.ok ? await response.arrayBuffer() : undefined
  const problem = originalProblem(response, data?.byteLength, a.size === 0) ?? (a.size != null && data?.byteLength !== a.size && 'This file is incomplete.')
  if (problem) throw new Unread(problem)
  const words = wordsOf([new Uint8Array(data!)])
  if (words === null) throw new Unread(NO_WORDS)
  return words.replace(/\n$/, '')
}

// Markdown files show rendered (React elements, so HTML in the file stays text), with a switch to the source.
function TextAttachment({ a, ctx = NO_CTX }: { a: Attachment; ctx?: MarkdownContext }) {
  const [text, setText] = useState<string | null>(null)
  const [failure, setFailure] = useState('')
  const [attempt, setAttempt] = useState(0), again = () => { setFailure(''); setAttempt(n => n + 1) }
  const missing = useHubGone() && failure === NOT_LOADED
  useWhenBack(failure === NOT_LOADED, again)
  const [open, setOpen] = useState(false)
  const [source, setSource] = useState(false)
  const [clipped, setClipped] = useState(false)
  const rendered = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const request = new AbortController()
    fileText(a, request.signal).then((text) => { if (!request.signal.aborted) setText(text) },
      (e) => { if (!request.signal.aborted) setFailure(e instanceof Unread ? e.message : NOT_LOADED) })
    return () => request.abort()
  }, [a.url, a.size, attempt])
  const shownThere = workspaceRun(a)
  const { press, menu } = useFileMenu(a.url, a.filename, shownThere, text ? justText(text) : fileWords(a))
  const lang = languageOf(a.filename)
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
  if (failure === NO_WORDS) return <div className="file-box"><FileRow a={a} /></div>
  if (failure)
    return (
      <div className="file-box">
        <div className="file-row">
          <FileGlyph kind="file" />
          <div className="file-meta">
            <span dir="auto" title={a.filename}>{a.filename}</span>
            <span className="file-bytes num">{bytes(a.size)}</span>
          </div>
        </div>
        <div className="file-bytes">
          <span role="status">{missing ? notHere('This file is') : failure}</span>{!missing && <>{' '}
          <button className="link-button" onClick={again}>Retry preview</button></>}
        </div>
      </div>
    )
  const lines = text === null ? [] : text.split('\n')
  const more = md ? clipped : lines.length > PREVIEW_LINES
  const shown = open || !more ? lines : lines.slice(0, PREVIEW_LINES)
  return (
    <div className={`text-file${open ? ' open' : ''}${lang === 'md' ? ' markdown-file' : ''}`}>
      {md ? (
        <div className={`text-file-body text-file-markdown${more && !open ? ' clipped' : ''}`} ref={rendered}>
          <Markdown text={text} ctx={ctx} document />
        </div>
      ) : (
        <pre className="text-file-body" style={text === null ? { minHeight: PREVIEW_LINES * 16 + 32 } : undefined}>
          <code>{text !== null && <FileWords lang={lang} text={shown.join('\n')} />}</code>
        </pre>
      )}
      <div className="text-file-foot">
        {more && (
          <button className="icon-button text-file-toggle" onClick={(e) => refold(e.currentTarget.parentElement!.previousElementSibling as HTMLElement, () => setOpen(!open), open ? 'foot' : 0)} aria-expanded={open} aria-label={open ? 'Collapse' : 'Expand'} title={open ? 'Collapse' : `Expand (${lines.length} lines)`}>
            <Icon name="down" />
          </button>
        )}
        <span className="text-file-meta">
          {shownThere ? (
            <button type="button" className="text-file-name" dir="auto" data-opens-workspace="" {...press} onClick={shownThere} title={a.filename}>{a.filename}</button>
          ) : (
            <a className="text-file-name" dir="auto" {...press} href={a.url} target="_blank" rel="noreferrer noopener" title={a.filename}>{a.filename}</a>
          )}
          <span className="file-bytes num">
            {bytes(a.size)}
            {text !== null && ` · ${lines.length} ${lines.length === 1 ? 'line' : 'lines'}`}
          </span>
        </span>
        {lang === 'md' && text !== null && (
          <button className="icon-button" onClick={() => setSource(!source)} aria-pressed={source} aria-label={source ? 'View formatted' : 'View source'} title={source ? 'View formatted' : 'View source'}>
            <Icon name={source ? 'eye' : 'code'} />
          </button>
        )}
        {text !== null && <>
          {shownThere && <WorkspaceButton run={shownThere} />}
          <a className="icon-button text-file-whole" href={textLink(a.url)} target="_blank" rel="noreferrer noopener" aria-label="View whole file" title="View whole file">
            <Icon name="external" />
          </a>
          <a className="icon-button" href={a.url} download={a.filename} aria-label={`Download ${a.filename}`} title="Download">
            <Icon name="download" />
          </a>
        </>}
        {menu}
      </div>
    </div>
  )
}

function VideoAttachment({ a, onOpen }: { a: Attachment; onOpen: (inline: HTMLVideoElement | null) => void }) {
  const [shown, setShown] = useState(!isSpoiler(a))
  const [begun, setBegun] = useState(false)
  const tile = useRef<HTMLDivElement>(null), kept = useKeptStill(shown ? a.url : '')
  const { src, still: ownStill, lack, hear, making } = useFilm(a.url, a.width, () => tile.current?.querySelector('video') ?? null)
  const expand = (e: React.MouseEvent<HTMLButtonElement>) => {
    // Opening the viewer creates a second player. Never leave this one
    // playing underneath it, even when autoplay in the viewer is disabled.
    const inline = e.currentTarget.parentElement?.querySelector('video') ?? null
    inline?.pause()
    onOpen(inline)
  }
  const style: CSSProperties | undefined = a.width && a.height ? { width: Math.round(a.width * Math.min(1, 550 / a.width, 350 / a.height)), aspectRatio: `${a.width} / ${a.height}` } : undefined
  return (
    <div ref={tile} className={`video-attachment${shown ? '' : ' spoiler'}${begun ? ' begun' : ''}`} style={style} onPlayCapture={() => setBegun(true)}>
      {shown ? <InlineVideo src={src} poster={ownStill ?? kept ?? (src === a.url || src.startsWith('blob:') ? undefined : posterOf(a.url))} firstFrame controls preload="metadata" playsInline {...hear} style={still(lack, a.url)} /> : <CoveredStill url={a.url} />}
      {shown && lack && <VideoFallback lack={lack} url={a.url} name={a.filename} making={making} />}
      {shown ? (
        <button className="video-expand icon-button" onClick={expand} aria-label="Open full screen" title="Open full screen">
          <Icon name="expand" />
        </button>
      ) : (
        <button className="spoiler-cover" onClick={() => setShown(true)} aria-label="Show spoiler">
          <span className="spoiler-pill">Spoiler</span>
        </button>
      )}
    </div>
  )
}

// Uncopied history can still contain a signed upstream address. It is not
// a hub original and opening the conversation must not contact the CDN.
export const archiveLink = (url: string) => /^(?:https?:)?\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/attachments\/\d+\/(\d+)\/([^/?#]+)/i.exec(url)
export const unavailableFile = (a: Attachment) => a.missing || !a.url || Boolean(archiveLink(a.url))

// A spoilered file that is no picture or video (a document, a text file, audio, one no longer
// available; the Workspace's view of a file) is covered until he asks for it, as Discord's. Covered,
// its children are not mounted: nothing of the file is drawn, named, read out or fetched (its name can
// be the secret; a title, a download's name and a screen reader's label would all say it). A picture
// and a video have their own covers over their own pixels (MediaCell, VideoPlayer).
/** `spoiler`: whether it starts covered. `onReveal`: told once, as he asks. `className`: for a host
 *  that sizes the cover itself. A new `key` covers it again (a message's files changed, a newer file). */
export function SpoilerCover({ spoiler, onReveal, className, children }: { spoiler: boolean; onReveal?: () => void; className?: string; children: ReactNode }) {
  const [shown, setShown] = useState(!spoiler)
  if (shown) return <>{children}</>
  return (
    <button type="button" className={`spoiler-file${className ? ` ${className}` : ''}`} onClick={() => { setShown(true); onReveal?.() }} aria-label="Show spoiler">
      <FileGlyph kind="file" />
      <span className="spoiler-file-lines" aria-hidden="true" />
      <span className="spoiler-pill">{SPOILER_WORD}</span>
    </button>
  )
}

function MissingFile({ a, caption = a.description, spoiler }: { a: Attachment; caption?: string; spoiler?: boolean }) {
  const kind = kindOf(a)
  const what = kind === 'image' ? 'Image' : kind === 'video' ? 'Video' : kind === 'audio' ? 'Audio' : 'File'
  return (
    <div className="missing-file" title={a.filename}>
      <Icon name="file" size={20} />
      <span className="missing-name" dir="auto">{a.filename}</span>
      <span className="missing-note">
        {what} no longer available{a.size ? ` · ${bytes(a.size)}` : ''}
        {caption && !spoiler && !isSpoiler(a) && <><br /><bdi>{caption}</bdi></>}
      </span>
    </div>
  )
}

type AttachmentProps = { attachments: Attachment[]; /** The files the numbers in a voice note's words are of, in order: each carries its own. */ numbered?: Attachment[]; flags?: number; voice?: (a: Attachment) => ReactNode; ctx?: MarkdownContext; /** The box a lone picture fits, where the chat's is too large (a popout). */ single?: { maxW: number; maxH: number }; /** In a chat row: who posted these and when, for the viewer. */ posted?: Posted }

export function Attachments(props: AttachmentProps) {
  if (!props.attachments.length) return null
  const attachments: Attachment[] = [], gone: Attachment[] = []
  for (const a of props.attachments) (unavailableFile(a) && !uploadKey(a.id) ? gone : attachments).push(a)
  const missing = gone.map(a => <SpoilerCover key={a.id} spoiler={isSpoiler(a)}><MissingFile a={a} /></SpoilerCover>)
  if (!attachments.length) return <div className="attachments">{missing}</div>
  return <AttachmentScope {...props} attachments={attachments} missing={missing} />
}

/** Another key with each change of the files. A file he sent stays the same one as the hub gets it and gives it an id and
 *  an address: it is drawn from this device's own all along (sent-files.ts). */
function useFilesKey(attachments: Attachment[]) {
  const last = useRef<{ key: number; files: { is: string; drawn: string; spoiler: boolean }[] }>({ key: 0, files: [] })
  const files = attachments.map((a) => ({ is: JSON.stringify([a.id, a.url, a.filename]), drawn: sentPicture(a.url) ?? a.url, spoiler: isSpoiler(a) }))
  const was = last.current
  const same = files.length === was.files.length && files.every((f, i) => f.spoiler === was.files[i]!.spoiler && (f.is === was.files[i]!.is || (f.drawn !== '' && f.drawn === was.files[i]!.drawn)))
  last.current = { key: same ? was.key : was.key + 1, files }
  return last.current.key
}

// An open viewer holds a snapshot of the original gallery. Retire that
// snapshot and its players on replacement or access change, not text edits.
function AttachmentScope(props: AttachmentProps & { missing: ReactNode }) {
  // A permission refresh keeps what is shown until it settles, and a settled loss of its chat
  // retires it; another account mounts afresh, so no preview fetched under other permissions is reused.
  const scope = useAccessScope(), files = useFilesKey(props.attachments)
  if (scope === null) return null
  return <AttachmentSet key={`${scope} ${files}`} {...props} />
}

const Numbered = ({ n, children }: { n?: number; children: ReactNode }) => (n ? <div className="numbered-file" data-n={n}>{children}</div> : children)
const PICTURED = new Set<string>(['image', 'video'])
function AttachmentSet({ attachments, flags, voice: Voice, ctx, single, posted, missing, numbered }: AttachmentProps & { missing: ReactNode }) {
  const [view, setView] = useState<{ items: Viewable[]; index: number } | null>(null)
  const tiles = useRef<HTMLDivElement>(null)
  const voice = ((flags ?? 0) & IS_VOICE) !== 0
  const numberOf = (a: Attachment) => numbered && numbered.indexOf(a) + 1
  const kinds = attachments.map((a) => (uploadKey(a.id) && (!a.url || !PICTURED.has(kindOf(a))) ? 'upload' : kindOf(a)))
  // Pictures and videos share Discord's mosaic in upload order; a lone video keeps its player.
  const media = attachments.filter((_, i) => kinds[i] === 'image' || kinds[i] === 'video')
  const gallery = media.map((a): Viewable => ({ url: a.url, name: a.filename, tint: a.tint, alt: a.description, size: a.size, width: a.width, height: a.height, video: kindOf(a) === 'video', fileId: a.id, ...(uploadKey(a.id) && { upload: a.id }), n: numberOf(a) }))
  const ticking = useJustUp(media.length === 1 ? media[0]!.id : undefined)
  const lone = media.length === 1 && gallery[0]!.video && !gallery[0]!.upload && ticking === undefined ? media[0]! : null
  return (
    <div className="attachments" ref={tiles}>
      {lone ? <Numbered n={numberOf(lone)}><VideoAttachment a={lone} onOpen={inline => setView({ items: [{ ...gallery[0]!, inline }], index: 0 })} /></Numbered> : media.length > 0 && <Mosaic items={gallery} spoilers={media.map(isSpoiler)} onOpen={(index, items) => setView({ items, index })} onWorkspace={(index) => (gallery[index]!.upload ? undefined : workspaceRun(media[index]!))} onDraw={posted?.draw} {...(single && { single })} />}
      {attachments.map((a, i) => {
        const kind = kinds[i]
        if (kind === 'upload') return <Numbered key={a.id} n={numberOf(a)}><UploadRow a={a} /></Numbered>
        if (kind === 'audio' && voice && Voice) return <div key={a.id}>{Voice(a)}</div>
        const file = kind === 'audio' ? <AudioAttachment a={a} /> : kind === 'text' ? <TextAttachment key={a.size} a={a} ctx={ctx} /> : kind === 'file' ? (
          <div className="file-box">
            <FileRow a={a} />
          </div>
        ) : null
        return file && <Numbered key={a.id} n={numberOf(a)}><SpoilerCover spoiler={isSpoiler(a)}>{file}</SpoilerCover></Numbered>
      })}
      {missing}
      {view && <ReelLightbox items={view.items} start={view.index} tiles={tiles.current} onClose={() => setView(null)} posted={posted} />}
    </div>
  )
}

// A Components V2 media gallery where the message places it. One picture shows up to 600
// wide, as Discord shows a one-item gallery; several share Discord's mosaic. `missing`: the
// attachment for which no local original is available.
export type GalleryItem = Viewable & { spoiler?: boolean; missing?: Attachment; attachment?: Attachment }

/** All galleries of one message in their order: the viewer goes on from one to the next, as numbered pictures each stand in
 *  a gallery of their own. What a cover hides is in none of them. */
export type GalleryGroup = { of: object; items: GalleryItem[] }
export const MessageGalleries = createContext<{ groups: GalleryGroup[]; posted?: Posted }>({ groups: [] })

/** `of`: the component it is drawn from. */
export function Gallery({ items, of }: { items: GalleryItem[]; of: object }) {
  // The open lightbox owns a snapshot, including its holds and copy sources.
  // Retire it on the same boundaries as ordinary message attachments.
  const scope = useAccessScope(), { groups } = useContext(MessageGalleries)
  if (scope === null) return null
  const known = (list: GalleryItem[]) => list.map(i => [i.url, i.name, i.video, i.spoiler, i.missing?.id])
  const key = JSON.stringify([scope, known(items), groups.map((g) => known(g.items))])
  return <GallerySet key={key} items={items} of={of} />
}

function GallerySet({ items, of }: { items: GalleryItem[]; of: object }) {
  const { groups, posted } = useContext(MessageGalleries)
  const [view, setView] = useState<{ items: Viewable[]; index: number } | null>(null)
  const tiles = useRef<HTMLDivElement>(null)
  const show = (index: number, own: GalleryItem[]) => {
    const at = groups.findIndex((g) => g.of === of)
    const before = groups.slice(0, Math.max(0, at)).flatMap((g) => g.items), after = at < 0 ? [] : groups.slice(at + 1).flatMap((g) => g.items)
    setView({ items: [...before, ...own, ...after], index: before.length + index })
  }
  const live = items.filter((i) => !i.missing)
  const lone = live.length === 1 && live[0]!.video ? live[0]! : null
  return (
    <div className="gallery" ref={tiles}>
      {lone ? (
        <VideoAttachment a={{ id: lone.url, filename: lone.name, size: lone.size ?? 0, url: lone.url, proxy_url: lone.url, width: lone.width, height: lone.height, spoiler: lone.spoiler }} onOpen={inline => show(0, [{ ...lone, inline }])} />
      ) : (
        live.length > 0 && <Mosaic items={live} spoilers={live.map((i) => Boolean(i.spoiler))} onOpen={show} onWorkspace={(i) => live[i]!.attachment && workspaceRun(live[i]!.attachment!)} onDraw={posted?.draw} single={{ maxW: 600, maxH: 350 }} />
      )}
      {items.map((i, n) => i.missing && <SpoilerCover key={n} spoiler={Boolean(i.spoiler) || isSpoiler(i.missing)}><MissingFile a={i.missing} caption={i.alt} spoiler={i.spoiler} /></SpoilerCover>)}
      {view && <ReelLightbox items={view.items} start={view.index} tiles={tiles.current?.closest<HTMLElement>('.message') ?? tiles.current} onClose={() => setView(null)} posted={posted} />}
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
          <Frame src={`${raw}${raw.includes('?') ? '&' : '?'}autoplay=1&auto_play=1`} title={e.title ?? 'Video'} allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen />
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
        <a href={page} target="_blank" rel="noreferrer noopener" aria-label="Open in Browser" title="Open in Browser">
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
  const heading = e.title && displayText(e.title)
  const title = heading && (web(e.url) ? <a href={web(e.url)} target="_blank" rel="noreferrer noopener">{heading}</a> : heading)
  const author = e.author?.name && (web(e.author.url) ? <a href={web(e.author.url)} target="_blank" rel="noreferrer noopener">{e.author.name}</a> : e.author.name)
  const authorIcon = pic(e.author?.proxy_icon_url) ?? pic(e.author?.icon_url)
  const footerIcon = pic(e.footer?.proxy_icon_url) ?? pic(e.footer?.icon_url)
  const when = e.timestamp ? stamp(e.timestamp) : ''
  // A single picture sets the content width. The card adds its own responsive inset. A small one does not when
  // words stand with it: they would run down the card a word or two to the line.
  const one = !video && images.length === 1 ? images[0]! : null
  const pictured = one?.width && one.height ? Math.round(one.width * Math.min(1, 400 / one.width, 300 / one.height)) : 0
  const worded = Boolean(e.title || e.description || e.fields?.length || e.author?.name || e.footer?.text)
  // Several share the widest room a single one gets: left to the words, a short title made them stamps.
  const hug = !video && images.length > 1 ? 400 : pictured >= 300 || !worded ? pictured : 0
  // A link's preview: made by the hub (its picture is the hub's own file) or by Discord.
  const linkCard = (e.type === 'link' || e.type === 'article' || e.type === 'video') && Boolean(web(e.url))
  const shown = thumbUrl ?? images[0]?.url
  const maker = linkCard ? (shown ? (fromHub(shown) ? 'hub' : 'discord') : 'hub') : shown && !fromHub(shown) ? 'picture' : null
  return (
    <article className={`embed-card${thumb ? ' has-thumb' : ''}${video ? ' has-video' : ''}${hug ? ' hugs-image' : ''}`} style={{ '--embed-color': hex(e.color), ...(hug && { '--embed-width': `${hug}px` }) } as CSSProperties}>
      {maker && <PreviewInfo maker={maker} />}
      {e.provider?.name && <div className="embed-provider" dir="auto">{web(e.provider.url) ? <a href={web(e.provider.url)} target="_blank" rel="noreferrer noopener">{e.provider.name}</a> : e.provider.name}</div>}
      {author && (
        <div className="embed-author">
          {authorIcon && <img src={authorIcon} alt="" />}
          <span dir="auto">{author}</span>
        </div>
      )}
      {title && <div className="embed-heading" dir="auto">{title}</div>}
      {e.description && (
        <div className="embed-description">
          <Markdown text={e.description} ctx={ctx} under={e.title} />
        </div>
      )}
      {e.fields?.length ? (
        <div className="embed-fields">
          {e.fields.map((f, i) => (
            <div key={i} className="embed-field" style={{ gridColumn: cols[i] }}>
              <div className="embed-field-label" dir="auto">{displayText(f.name)}</div>
              <Markdown text={f.value} ctx={ctx} under={f.name} />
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
            {inSentence(e.footer?.text)}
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

type EmbedProps = { embeds: Embed[]; ctx: MarkdownContext; onRemove?: (button: HTMLButtonElement) => void }

// What one Kimaki tells another beside the words (its src/remote-send.ts): an embed that is only a footer.
const machineNote = (e: Embed) => /^kimaki-(send|result)-v\d+:/.test(e.footer?.text ?? '') && !e.title && !e.description
/** The cards that say something: no picture shown bare, and nothing of a machine's. */
export const wordCards = (embeds: Embed[]) => embeds.filter((e) => !machineNote(e) && !bare(e))

export function Embeds(props: EmbedProps) {
  const embeds = props.embeds.some(machineNote) ? props.embeds.filter((e) => !machineNote(e)) : props.embeds
  if (!embeds.length) return null
  return <EmbedScope {...props} embeds={embeds} />
}

function EmbedScope(props: EmbedProps) {
  const { embeds } = props
  // Kept through an access check (the row goes on a settled loss); another account mounts afresh.
  const scope = useAccessScope()
  const key = JSON.stringify([scope ?? '', embeds.map(e => [e.type, e.url, media(e.image), media(e.video), media(e.thumbnail)])])
  return <EmbedSet key={key} {...props} />
}

function EmbedSet({ embeds, ctx, onRemove }: EmbedProps) {
  const reduced = useReducedMotion()
  const [view, setView] = useState<{ items: Viewable[]; index: number } | null>(null)
  const open = (items: Viewable[], index: number) => setView({ items, index })
  return (
    <div className={onRemove ? 'embeds removable' : 'embeds'}>
      {onRemove && <button type="button" className="icon-button remove-previews" aria-label="Remove link previews" title="Remove link previews" aria-haspopup="menu" onClick={e => {
        e.stopPropagation()
        onRemove(e.currentTarget)
      }}><Icon name="close" /></button>}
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
                // Reduced motion: it waits for its own Play.
                autoPlay={!reduced}
                controls={reduced}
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
  const { embeds, files } = cardFiles((snapshot.flags ?? 0) & SUPPRESS_EMBEDS ? [] : snapshot.embeds ?? [], attachments)
  return (
    <div className="forwarded">
      <div className="forwarded-label">
        <Icon name="forward" size={16} />
        Forwarded
      </div>
      <div className="forwarded-body">
        <Markdown text={snapshot.content} ctx={ctx} />
        <Embeds embeds={embeds} ctx={ctx} />
        <Attachments attachments={files} flags={snapshot.flags} ctx={ctx} />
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

// CSS animation preferences do not stop APNG or GIF frames. Draw the still
// directly from the loaded image without reading or exporting its pixels.
function StickerArt({ src, name, still, onError }: { src: string; name: string; still: boolean; onError: () => void }) {
  const image = useRef<HTMLImageElement>(null)
  const frame = useRef<HTMLCanvasElement>(null)
  const freeze = () => {
    const img = image.current, canvas = frame.current
    if (!canvas || !img?.naturalWidth) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return onError()
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  }
  useLayoutEffect(freeze, [still])
  const fit: CSSProperties = { display: 'block', width: '100%', height: '100%', objectFit: 'contain' }
  return <>
    <img ref={image} src={src} alt={name} loading="lazy" draggable={false} onLoad={freeze} onError={onError} style={{ ...fit, opacity: still ? 0 : 1 }} />
    {still && <canvas ref={frame} width={320} height={320} aria-hidden="true" style={{ ...fit, position: 'absolute', inset: 0, pointerEvents: 'none' }} />}
  </>
}

function Sticker({ item, reduced }: { item: StickerItem; reduced: boolean }) {
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)
  const name = item.name?.trim() || 'Sticker'
  // A missing sticker is still a sticker, not a double-tap on the message.
  if (failed || item.format_type === 3) return <span className="sticker missing" dir="auto" role="img" aria-label={name} title={name} onClick={e => e.stopPropagation()}>{name}</span>
  const file = item.format_type === 4 ? 'gif' : 'png'
  const src = `https://media.discordapp.net/stickers/${item.id}.${file}?size=320`
  const still = reduced && (item.format_type === 2 || item.format_type === 4)
  const art = <StickerArt src={src} name={name} still={still} onError={() => setFailed(true)} />
  // Leave the hold and context menu with the message. The cell's text is
  // also the name used by the selection serializer, even for a still frame.
  return <>
    <span className="sticker" role="button" tabIndex={0} aria-haspopup="dialog" aria-label={`View sticker: ${name}`} title={name}
      style={{ position: 'relative', cursor: 'pointer', WebkitTapHighlightColor: 'transparent' }}
      onClick={e => { e.stopPropagation(); setOpen(true) }}
      onKeyDown={e => {
        if (e.altKey || e.metaKey || e.ctrlKey || (e.key !== 'Enter' && e.key !== ' ')) return
        e.preventDefault(); e.stopPropagation()
        if (!e.repeat) setOpen(true)
      }}>
      <span hidden>{name}</span>{art}
    </span>
    {open && <Dialog title="Sticker" onClose={() => setOpen(false)}
      footer={isPhone() ? close => <button type="button" className="button" onClick={close}>Close</button> : undefined}>
      <div style={{ position: 'relative', width: 320, maxWidth: '100%', aspectRatio: '1', margin: 'auto' }}>{art}</div>
      <div className="alt-text" dir="auto">{name}</div>
    </Dialog>}
  </>
}

export function Stickers({ items }: { items: StickerItem[] }) {
  const reduced = useReducedMotion()
  return (
    <div className="stickers">
      {items.map((s) => (
        <Sticker key={`${s.id}:${s.format_type}`} item={s} reduced={reduced} />
      ))}
    </div>
  )
}

type PollProps = { initial: Poll; channel: string; message: string; readOnly: boolean }

export function PollCard(props: PollProps) {
  const listed = useStore(() => !!store.channel(props.channel))
  const scope = useAccessScope(() => listed)
  const first = useRef(scope)
  if (first.current === null) first.current = scope
  if (scope === null) return null
  return <ViewerPoll key={`${scope}:${props.channel}:${props.message}:${props.readOnly}`} {...props} useInitial={scope === first.current} />
}

const pollClosed = (poll: Poll) => !!poll.results?.is_finalized || (poll.expiry != null && !(Date.parse(poll.expiry) > hubNow()))
const deniedPoll = (error: unknown) => error instanceof ApiError && [401, 403, 404].includes(error.status)

function ViewerPoll({ initial, channel, message, readOnly, useInitial }: PollProps & { useInitial: boolean }) {
  const [result, setPoll] = useState<Poll | null>(useInitial ? initial : null)
  const poll = readOnly ? initial : result
  // The hub counts a vote as a reaction.
  const mayVote = useStore(() => can(P.ADD_REACTIONS, channel))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const revision = useRef(0)
  const voting = useRef(false)
  const refreshAfter = useRef(false)
  const [, tick] = useState(0)
  const expiry = poll?.expiry
  useEffect(() => {
    if (!expiry) return
    const until = Date.parse(expiry)
    let timer: number
    const check = () => {
      const delay = until - hubNow()
      if (delay > 0) timer = window.setTimeout(check, Math.min(delay, 2_147_483_647))
      else tick(n => n + 1)
    }
    check()
    return () => window.clearTimeout(timer)
  }, [expiry])
  function refresh() {
    // A read started during a write can sample the old ballot and finish last.
    if (voting.current) { refreshAfter.current = true; return }
    const current = ++revision.current
    void api.poll(channel, message).then(next => {
      if (current === revision.current) setPoll(next)
    }, e => {
      if (current === revision.current && deniedPoll(e)) setPoll(null)
    })
  }
  useLayoutEffect(() => () => { revision.current++ }, [])
  useEffect(() => {
    if (readOnly) return
    refresh()
    const unsubscribe = store.onEvent((type, data) => {
      if (type === 'RESYNC' || (type === 'POLL_CHANGED' && data.message_id === message)) refresh()
    })
    return () => { unsubscribe() }
  }, [initial, channel, message, readOnly])
  async function vote(id: number) {
    if (!poll || voting.current || pollClosed(poll) || readOnly || !mayVote || store.data.pendingAccess || !store.channel(channel)) return
    const mine = [...counts.values()].filter(c => c.me_voted).map(c => c.id)
    const answers = mine.includes(id) ? mine.filter(a => a !== id) : poll.allow_multiselect ? [...mine, id] : [id]
    voting.current = true
    setBusy(true)
    setError('')
    const current = ++revision.current
    try {
      const next = await api.poll(channel, message, answers)
      if (current === revision.current) setPoll(next)
    } catch (e) {
      if (current !== revision.current) return
      // The vote was refused; whether he may still see the poll is for the next read to say.
      if (deniedPoll(e)) { refreshAfter.current = true; setPoll(null) }
      else if (e instanceof ApiError && e.status === 409) { setPoll(null); refreshAfter.current = true }
      else setError('Could not confirm your vote. Check the results and try again.')
    } finally {
      if (current === revision.current) {
        voting.current = false
        setBusy(false)
        if (refreshAfter.current) { refreshAfter.current = false; refresh() }
      }
    }
  }
  if (!poll) return null
  const counts = new Map((poll.results?.answer_counts ?? []).map((c) => [c.id, readOnly ? { ...c, me_voted: false } : c]))
  const total = [...counts.values()].reduce((sum, c) => sum + c.count, 0)
  const closed = pollClosed(poll)
  const top = Math.max(0, ...[...counts.values()].map((c) => c.count))
  return (
    <div className={`poll${closed ? ' closed' : ''}`}>
      <div className="poll-question" dir="auto">{poll.question.text}</div>
      <div className="poll-hint">{closed ? 'Final results' : readOnly ? 'Read-only poll' : !mayVote ? 'You can’t vote here' : poll.allow_multiselect ? 'Select one or more answers' : 'Select one answer'}</div>
      {error && <ErrorRow>{error}</ErrorRow>}
      <div className="poll-answers">
        {poll.answers.map((a) => {
          const c = counts.get(a.answer_id)
          const pct = total ? Math.round(((c?.count ?? 0) / total) * 100) : 0
          return (
            <button type="button" key={a.answer_id} disabled={busy || closed || readOnly || !mayVote} aria-pressed={!!c?.me_voted} onClick={e => { e.stopPropagation(); void vote(a.answer_id) }} className={`poll-answer${c?.me_voted ? ' mine' : ''}${closed && top > 0 && c?.count === top ? ' winner' : ''}`} style={{ '--pct': `${pct}%` } as CSSProperties}>
              <span className="poll-fill" />
              {a.poll_media.emoji?.name && !a.poll_media.emoji.id && <span>{a.poll_media.emoji.name}</span>}
              <span className="poll-text" dir="auto">{a.poll_media.text}</span>
              {c?.me_voted && <Icon name="check" size={18} className="poll-mine" />}
              <span className="poll-count num">
                {c?.count ?? 0} {c?.count === 1 ? 'vote' : 'votes'} <b>{pct}%</b>
              </span>
            </button>
          )
        })}
      </div>
      <div className="poll-foot num">
        {total} {total === 1 ? 'vote' : 'votes'}
        {!closed && poll.expiry && <><span className="embed-dot"> • </span>{leftIn(Date.parse(poll.expiry) - hubNow())} left</>}
        {closed && <span className="embed-dot"> • Poll closed</span>}
      </div>
    </div>
  )
}
