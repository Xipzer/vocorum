// Edit Image: a picture attached to the message, cropped (freely or to a fixed shape), turned a
// quarter at a time, and drawn on with a pen in a few of the app's colours, with undo, before it
// is sent. Done makes a new file of the same kind and name, which takes the old one's place in the
// message and is uploaded in its stead; Cancel leaves the file as it was. On a phone it fills the
// screen; on a desktop it is a large dialog. Everything is kept in the turned picture's own terms
// (0 to 1 across and down), so the crop and the drawing turn with it.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { PageWaits } from './LoadingRows.tsx'
import { FormError } from './ErrorNote.tsx'
import { Icon } from './icons.tsx'
import { useModal } from './layers.ts'
import { handling } from './perf.ts'
import { PanelTabs } from './PanelTabs.tsx'
import { readyPictures } from './ready-pictures.ts'
import { Waits } from './WaitRing.tsx'

type Rect = { x: number; y: number; w: number; h: number }
type Stroke = { color: string; width: number; points: Array<[number, number]> }
/** What he did to a picture and did not take over: the editor opens with it again. */
export type Drawn = { shape: Shape; history: Shape[]; mode: 'crop' | 'draw' }
type Shape = { turn: 0 | 1 | 2 | 3; crop: Rect; strokes: Stroke[] }
type Ratio = { label: string; value: number | null | 'original' }

const RATIOS: Ratio[] = [
  { label: 'Free', value: null },
  { label: 'Original', value: 'original' },
  { label: 'Square', value: 1 },
  { label: '4:3', value: 4 / 3 },
  { label: '16:9', value: 16 / 9 },
]
// The app's own colours, by name.
export const PEN_COLOURS: Array<{ label: string; value: string }> = [
  { label: 'White', value: '#ffffff' },
  { label: 'Black', value: '#0a0a0d' },
  { label: 'Red', value: '#f23f43' },
  { label: 'Orange', value: '#ff8a1f' },
  { label: 'Yellow', value: '#f5c400' },
  { label: 'Green', value: '#3fb68b' },
  { label: 'Cyan', value: '#00d2ff' },
  { label: 'Blue', value: '#3b6cff' },
  { label: 'Purple', value: '#9b5cff' },
  { label: 'Pink', value: '#ff2e88' },
]
// The pen's widths on screen, kept in the picture's terms so it saves as it looks.
const PEN_SIZES: Array<{ label: string; px: number }> = [
  { label: 'Thin', px: 3 },
  { label: 'Medium', px: 6 },
  { label: 'Thick', px: 12 },
]
const FULL: Rect = { x: 0, y: 0, w: 1, h: 1 }
const MIN = 0.05
// The largest output side: a picture bigger than this is scaled down to it.
const MAX_SIDE = 8192

/** A picture the editor can open: one in the page (not a photo the app holds), of a kind a canvas writes back. */
export const editable = (file: File | undefined) => Boolean(file && /^image\/(png|jpeg|webp|heic|heif|bmp)$/.test(file.type))

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
// A quarter turn clockwise, in the turned picture's terms.
const turnPoint = ([x, y]: [number, number]): [number, number] => [1 - y, x]
const turnRect = (r: Rect): Rect => ({ x: 1 - (r.y + r.h), y: r.x, w: r.h, h: r.w })

// The largest rectangle of `ratio` (width over height, in pixels) centred in the picture.
function fit(ratio: number, W: number, H: number): Rect {
  const w = Math.min(W, H * ratio), h = w / ratio
  return { x: (W - w) / 2 / W, y: (H - h) / 2 / H, w: w / W, h: h / H }
}

function draw(ctx: CanvasRenderingContext2D, img: HTMLImageElement | undefined, shape: Shape, W: number, H: number, scale: number) {
  if (img) {
    const w0 = img.naturalWidth * scale, h0 = img.naturalHeight * scale
    ctx.save()
    ctx.translate((W * scale) / 2, (H * scale) / 2)
    ctx.rotate((shape.turn * Math.PI) / 2)
    ctx.drawImage(img, -w0 / 2, -h0 / 2, w0, h0)
    ctx.restore()
  }
  const side = Math.min(W, H) * scale
  for (const s of shape.strokes) {
    ctx.strokeStyle = s.color
    ctx.lineWidth = s.width * side
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    s.points.forEach(([x, y], i) => (i ? ctx.lineTo(x * W * scale, y * H * scale) : ctx.moveTo(x * W * scale, y * H * scale)))
    if (s.points.length === 1) ctx.lineTo(s.points[0]![0] * W * scale + 0.01, s.points[0]![1] * H * scale)
    ctx.stroke()
  }
}

/** The edited picture as a file of the same kind (a kind a canvas cannot write becomes a JPEG). */
async function render(img: HTMLImageElement, shape: Shape, file: File): Promise<File> {
  const turned = shape.turn % 2 === 1
  const W = turned ? img.naturalHeight : img.naturalWidth, H = turned ? img.naturalWidth : img.naturalHeight
  const scale = Math.min(1, MAX_SIDE / Math.max(W, H))
  const full = document.createElement('canvas')
  full.width = Math.round(W * scale)
  full.height = Math.round(H * scale)
  draw(full.getContext('2d')!, img, shape, W, H, scale)
  const c = shape.crop
  const out = document.createElement('canvas')
  out.width = Math.max(1, Math.round(c.w * full.width))
  out.height = Math.max(1, Math.round(c.h * full.height))
  out.getContext('2d')!.drawImage(full, Math.round(c.x * full.width), Math.round(c.y * full.height), out.width, out.height, 0, 0, out.width, out.height)
  const type = /^image\/(png|jpeg|webp)$/.test(file.type) ? file.type : 'image/jpeg'
  const blob = await new Promise<Blob | null>((done) => out.toBlob(done, type, 0.92))
  if (!blob) throw new Error('The picture could not be saved.')
  const name = type === file.type ? file.name : file.name.replace(/\.[^.]+$/, '') + '.jpg'
  return new File([blob], name, { type, lastModified: Date.now() })
}

type Measured = { width?: number | null; height?: number | null }
/** How large the picture is that the page shows at `seen`, where that is at hand at once. `natural`: the file's own size, where it is
 *  known: a small copy's is rounded to whole pixels, and the picture would move by one as the file takes its place. */
function standing(seen: string | undefined, natural: Measured | undefined) {
  const img = new Image()
  if (seen) img.src = seen
  const { complete, naturalWidth: w, naturalHeight: h } = img, { width, height } = natural ?? {}
  if (!complete || !w) return
  return width && height && Math.abs((width * h) / (height * w) - 1) < 0.02 ? { w: width, h: height } : { w, h }
}

/** `seen`: the address under which the page shows the picture. So it stands here from the first frame on, to be worked on until the
 *  file itself is decoded. `onDone` gets the new file with an address of it that can be painted at once. */
export function ImageEditor({ file, seen, natural, load, start = 'crop', left, onDone, onClose }: { file?: File; seen?: string; natural?: Measured; start?: 'crop' | 'draw'; load?: () => Promise<File>; left?: Drawn; onDone: (file: File, preview: string) => void; /** `left`: there were changes. */ onClose: (left?: Drawn) => void }) {
  const root = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  // Not asked for in `ready`: WebKit paints nothing of a picture while it decodes it ahead.
  const [stand] = useState(() => standing(seen, natural))
  const [ready] = useState(readyPictures)
  const [img, setImg] = useState<HTMLImageElement>()
  const [failed, setFailed] = useState(false)
  const [shape, setShape] = useState<Shape>(left?.shape ?? { turn: 0, crop: FULL, strokes: [] })
  const [history, setHistory] = useState<Shape[]>(left?.history ?? [])
  // What Undo took back, for Redo; a new change empties it.
  const [future, setFuture] = useState<Shape[]>([])
  const [pen, setPen] = useState(PEN_SIZES[1]!)
  const [mode, setMode] = useState<'crop' | 'draw'>(left?.mode ?? start)
  const [ratio, setRatio] = useState<Ratio>(RATIOS[0]!)
  const [colour, setColour] = useState(PEN_COLOURS.find((c) => c.label === 'Cyan')!.value)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const pending = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => pending.current?.abort(), [])
  const cancel = () => { pending.current?.abort(); onClose(history.length ? { shape, history, mode } : undefined) }
  const layer = useRef<HTMLDivElement>(null)
  useModal(root, cancel, { hold: true, layer })

  // The new file is made of the file itself, never of what the page shows of it.
  const whole = useRef<Promise<{ file: File; img: HTMLImageElement }>>(undefined)
  useEffect(() => {
    let live = true, url = ''
    const open = async () => {
      // A photo the app holds comes at an editing size (photos.ts edit).
      const own = file ?? (await load!())
      if (!live) throw new Error('Closed')
      url = URL.createObjectURL(own)
      if (!(await ready.ask(url))) throw new Error('No picture')
      return { file: own, img: ready.here(url)! }
    }
    whole.current = open()
    whole.current.then(({ img }) => live && setImg(img), () => {
      if (!live) return
      pending.current?.abort()
      setSaving(false)
      setFailed(true)
    })
    return () => { live = false; ready.keep([]); URL.revokeObjectURL(url) }
    // Once, as it opens: a new `load` each render is the same photo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const turned = shape.turn % 2 === 1, own = img ? { w: img.naturalWidth, h: img.naturalHeight } : stand, shown = !failed && Boolean(own)
  const W = own ? (turned ? own.h : own.w) : 1
  const H = own ? (turned ? own.w : own.h) : 1
  // The picture's size on screen: as large as the stage allows.
  useLayoutEffect(() => {
    const el = stage.current
    if (!el || !shown) return
    const place = () => {
      const s = Math.min(el.clientWidth / W, el.clientHeight / H)
      setSize({ w: Math.floor(W * s), h: Math.floor(H * s) })
    }
    place()
    const watch = new ResizeObserver(place)
    watch.observe(el)
    return () => watch.disconnect()
  }, [shown, W, H])
  useLayoutEffect(() => {
    const c = canvas.current
    if (!c || !size.w) return
    const dpr = window.devicePixelRatio || 1
    c.width = Math.round(size.w * dpr)
    c.height = Math.round(size.h * dpr)
    const ctx = c.getContext('2d')!
    ctx.clearRect(0, 0, c.width, c.height)
    draw(ctx, img, shape, W, H, (size.w * dpr) / W)
  }, [img, shape, size, W, H])

  const commit = (next: Shape) => {
    setHistory((h) => [...h, shape])
    setFuture([])
    setShape(next)
  }
  const undo = () => {
    if (!history.length) return
    setFuture((f) => [shape, ...f])
    setShape(history.at(-1)!)
    setHistory(history.slice(0, -1))
  }
  const redo = () => {
    if (!future.length) return
    setHistory((h) => [...h, shape])
    setShape(future[0]!)
    setFuture(future.slice(1))
  }
  const ratioOf = (r: Ratio) => (r.value === 'original' ? (shown ? W / H : 1) : r.value)
  const pickRatio = (r: Ratio) => {
    setRatio(r)
    const value = ratioOf(r)
    if (value) commit({ ...shape, crop: fit(value, W, H) })
  }
  const turn = () => {
    const next: Shape = { turn: ((shape.turn + 1) % 4) as Shape['turn'], crop: turnRect(shape.crop), strokes: shape.strokes.map((s) => ({ ...s, points: s.points.map(turnPoint) })) }
    const value = ratioOf(ratio)
    // A fixed shape stays that shape across the turn: the crop is fitted again.
    if (value && ratio.value !== 'original') next.crop = fit(value, turned ? W : H, turned ? H : W)
    commit(next)
  }

  // Where a pointer is on the picture, 0 to 1 across and down.
  const at = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = canvas.current!.getBoundingClientRect()
    return [clamp((e.clientX - r.left) / r.width, 0, 1), clamp((e.clientY - r.top) / r.height, 0, 1)]
  }
  type Handle = 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'e' | 'w'
  const gesture = useRef<{ pointer: number; kind: 'pen' | 'move' | 'corner'; corner?: Handle; from: [number, number]; start: Shape } | null>(null)
  const down = (e: React.PointerEvent, kind: 'pen' | 'move' | 'corner', corner?: Handle) => {
    e.preventDefault()
    e.stopPropagation()
    if (gesture.current || saving) return
    // Held to the end even when the finger leaves the element (a pointer that cannot be held is
    // still followed while it is over it).
    try { (e.currentTarget as Element).setPointerCapture(e.pointerId) } catch { /* not an active pointer */ }
    const from = at(e)
    gesture.current = { pointer: e.pointerId, kind, corner, from, start: shape }
    if (kind === 'pen') setShape({ ...shape, strokes: [...shape.strokes, { color: colour, width: pen.px / Math.max(1, Math.min(size.w, size.h)), points: [from] }] })
  }
  const move = (e: React.PointerEvent) => {
    const g = gesture.current
    if (!g || g.pointer !== e.pointerId) return
    const [x, y] = at(e)
    if (g.kind === 'pen') return setShape((s) => ({ ...s, strokes: s.strokes.map((k, i) => (i === s.strokes.length - 1 ? { ...k, points: [...k.points, [x, y] as [number, number]] } : k)) }))
    const c = g.start.crop, dx = x - g.from[0], dy = y - g.from[1]
    if (g.kind === 'move') return setShape((s) => ({ ...s, crop: { ...c, x: clamp(c.x + dx, 0, 1 - c.w), y: clamp(c.y + dy, 0, 1 - c.h) } }))
    // A corner: the opposite one stays; with a fixed shape the height follows the width. An edge
    // moves only its own side (free shape only; with a fixed one it moves as its nearer corner).
    const value = ratioOf(ratio)
    const k = g.corner!
    if (k.length === 1 && !value) {
      if (k === 'n') { const y0 = clamp(y, 0, c.y + c.h - MIN); return setShape((s) => ({ ...s, crop: { ...c, y: y0, h: c.y + c.h - y0 } })) }
      if (k === 's') return setShape((s) => ({ ...s, crop: { ...c, h: clamp(y - c.y, MIN, 1 - c.y) } }))
      if (k === 'w') { const x0 = clamp(x, 0, c.x + c.w - MIN); return setShape((s) => ({ ...s, crop: { ...c, x: x0, w: c.x + c.w - x0 } })) }
      return setShape((s) => ({ ...s, crop: { ...c, w: clamp(x - c.x, MIN, 1 - c.x) } }))
    }
    const corner = k.length === 2 ? k : k === 'n' ? 'ne' : k === 's' ? 'se' : k === 'w' ? 'sw' : 'se'
    const left = corner.includes('w'), top = corner.startsWith('n')
    const fx = left ? c.x + c.w : c.x, fy = top ? c.y + c.h : c.y
    let w = clamp(left ? fx - x : x - fx, MIN, left ? fx : 1 - fx)
    let h = clamp(top ? fy - y : y - fy, MIN, top ? fy : 1 - fy)
    if (value) {
      // In pixels the shape is `value`; keep it, within the picture.
      h = (w * W) / value / H
      const room = top ? fy : 1 - fy
      if (h > room) { h = room; w = (h * H * value) / W }
      if (h < MIN) { h = MIN; w = (h * H * value) / W }
    }
    setShape((s) => ({ ...s, crop: { x: left ? fx - w : fx, y: top ? fy - h : fy, w, h } }))
  }
  const up = (e: React.PointerEvent) => {
    const g = gesture.current
    if (!g || g.pointer !== e.pointerId) return
    gesture.current = null
    if (e.type === 'pointercancel') return setShape(g.start)
    setHistory((h) => [...h, g.start])
    setFuture([])
  }

  const done = async () => {
    if (!shown || pending.current || gesture.current) return
    const request = pending.current = new AbortController()
    setSaveFailed(false)
    setSaving(true)
    try {
      const { file, img } = await whole.current!
      const result = await render(img, shape, file), preview = URL.createObjectURL(result)
      // Decoded by then, it is in its tile in the frame in which this goes.
      await ready.ask(preview)
      if (request.signal.aborted) URL.revokeObjectURL(preview)
      else onDone(result, preview)
    } catch {
      if (request.signal.aborted) return
      pending.current = null
      setSaveFailed(true)
      setSaving(false)
    }
  }
  const changed = history.length > 0

  return createPortal(
    <div ref={layer} className="image-editor-layer">
      <div ref={root} className="image-editor" role="dialog" aria-modal="true" aria-label="Edit Image" tabIndex={-1}>
        <div className="image-editor-head">
          <button className="button" onClick={cancel}>Cancel</button>
          <span className="image-editor-title">Edit Image</span>
          <button className="button success" onClick={() => void done()} disabled={!shown || saving || !changed}><Waits on={saving} failed={!!saveFailed}>Done</Waits></button>
        </div>
        {saveFailed && <FormError retry={() => void done()}>Couldn’t save the picture.</FormError>}
        <div ref={stage} className="image-editor-stage" inert={saving}>
          {failed && <p className="image-editor-failed" role="alert">This picture could not be opened here.</p>}
          {!failed && !shown && <PageWaits label="Opening the picture" />}
          {shown && size.w > 0 && (
            <div className={`image-editor-picture ${mode}`} style={{ width: size.w, height: size.h }}>
              {!img && <img src={seen} alt="" decoding="sync" draggable={false} style={{ width: turned ? size.h : size.w, height: turned ? size.w : size.h, rotate: `${shape.turn * 90}deg` }} />}
              <canvas ref={canvas} style={{ width: size.w, height: size.h }} aria-label="The picture" role="img" onPointerDown={(e) => mode === 'draw' && down(e, 'pen')} onPointerMove={handling('pointermove', move)} onPointerUp={up} onPointerCancel={up} />
              {mode === 'crop' && (
                <div className="image-editor-crop" aria-label="Crop" style={{ left: shape.crop.x * size.w, top: shape.crop.y * size.h, width: shape.crop.w * size.w, height: shape.crop.h * size.h }} onPointerDown={(e) => down(e, 'move')} onPointerMove={handling('pointermove', move)} onPointerUp={up} onPointerCancel={up}>
                  {(['nw', 'ne', 'sw', 'se', 'n', 's', 'e', 'w'] as const).map((k) => (
                    <span key={k} className={`image-editor-corner ${k}`} data-corner={k} onPointerDown={(e) => down(e, 'corner', k)} onPointerMove={handling('pointermove', move)} onPointerUp={up} onPointerCancel={up} />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="image-editor-tools" inert={saving}>
          {mode === 'crop' ? (
            <div className="image-editor-row">
              <PanelTabs radio label="Shape" value={ratio.label} onChange={(to) => pickRatio(RATIOS.find((r) => r.label === to)!)} tabs={RATIOS.map((r) => ({ id: r.label, label: r.label }))} />
            </div>
          ) : (
            <>
            <div className="image-editor-row" role="radiogroup" aria-label="Pen colour">
              {PEN_COLOURS.map((c) => (
                <button key={c.value} role="radio" aria-checked={colour === c.value} aria-label={c.label} className={`image-editor-colour${colour === c.value ? ' on' : ''}`} style={{ '--pen': c.value } as React.CSSProperties} onClick={() => setColour(c.value)} />
              ))}
            </div>
            <div className="image-editor-row" role="radiogroup" aria-label="Pen size">
              {PEN_SIZES.map((p) => (
                <button key={p.label} role="radio" aria-checked={pen.label === p.label} aria-label={p.label} className={`image-editor-size${pen.label === p.label ? ' on' : ''}`} style={{ '--dot': `${p.px + 4}px`, '--pen': colour } as React.CSSProperties} onClick={() => setPen(p)} />
              ))}
            </div>
            </>
          )}
          <div className="image-editor-row">
            <button className={`image-editor-tool${mode === 'crop' ? ' on' : ''}`} aria-pressed={mode === 'crop'} onClick={() => setMode('crop')}><Icon name="crop" size={22} /><span>Crop</span></button>
            <button className="image-editor-tool" onClick={turn}><Icon name="rotate" size={22} /><span>Rotate</span></button>
            <button className={`image-editor-tool${mode === 'draw' ? ' on' : ''}`} aria-pressed={mode === 'draw'} onClick={() => setMode('draw')}><Icon name="pencil" size={22} /><span>Draw</span></button>
            <button className="image-editor-tool" onClick={undo} disabled={!changed}><Icon name="undo" size={22} /><span>Undo</span></button>
            <button className="image-editor-tool redo" onClick={redo} disabled={!future.length}><Icon name="undo" size={22} /><span>Redo</span></button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
