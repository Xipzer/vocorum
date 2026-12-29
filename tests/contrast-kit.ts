// Words and signs measured against what really lies behind them: the page is drawn once as it is and once with its
// words left out, so a gradient, a veil or a picture under them counts as it is seen.
import fs from 'node:fs'
import type { Page } from 'playwright-core'
import sharp from 'sharp'

export type Weak = { kind: 'words' | 'sign'; what: string; ratio: number; ink: string; ground: string; at: string }
type Seen = { kind: 'words' | 'sign'; what: string; ink: [number, number, number, number]; least: number; rects: Array<[number, number, number, number]>; at: string }
type Raw = { data: Buffer; width: number; height: number; scale: number }
type Colour = [number, number, number]

const light = (c: Colour) => { const [r, g, b] = c.map((n) => n / 255).map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)) as Colour; return r * 0.2126 + g * 0.7152 + b * 0.0722 }
export const ratioOf = (a: Colour, b: Colour) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m) as [number, number]; return (x + 0.05) / (y + 0.05) }
const hex = (c: Colour) => `#${c.map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}`

const shot = async (p: Page, width: number): Promise<Raw> => {
  const { data, info } = await sharp(await p.screenshot({ animations: 'allow', caret: 'hide' })).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height, scale: info.width / width }
}
const pixels = ({ data, width, height, scale }: Raw, [x, y, w, h]: [number, number, number, number], step = 1): Colour[] => {
  const out: Colour[] = []
  for (let j = Math.max(0, Math.ceil(y * scale)); j < Math.min(height, Math.floor((y + h) * scale)); j += step) for (let i = Math.max(0, Math.ceil(x * scale)); i < Math.min(width, Math.floor((x + w) * scale)); i += step) { const n = (j * width + i) * 3; out.push([data[n]!, data[n + 1]!, data[n + 2]!]) }
  return out
}
const middle = (all: Colour[]): Colour => { const by = [...all].sort((a, b) => light(a) - light(b)); return by[Math.floor(by.length / 2)]! }

/** Faint in every theme, because it says something: each is dimmed as a whole, not drawn in a faint colour. */
export const MEANT = [
  '.member.away', // who is not here
  '.message.waiting', '.message.unsent', '.message.sending', // not sent yet
  '.cm-row:not(.unread)', // read already
  'html:has(:is(.settings-scrim, .overlay, .image-editor-layer)) .titlebar', // under the veil of what is open, which a press passes through
  '.chat:has(.attach-sheet):has(.upload-row) .messages', // behind the pictures he picks
]

/** Weak on Discord's own theme too, and measured there, so they stay as Discord has them: a colour's name in the theme's
 *  sheet, everywhere or only at the places given. */
const DISCORDS: Record<string, Array<[colour: string, only?: RegExp]>> = {
  ash: [
    ['--composer-placeholder'], ['--tab-accent'], ['--time-text'], ['--text-quiet'], ['--members-head'],
    ['--danger-text', /button\.soft-danger/], // on a phone's raised cards
    ['--text-muted', /settings-radio-text/], // under a choice on a phone's raised cards
  ],
}
/** Whether a weak word has a colour measured on Discord's own theme. */
export function asDiscord({ theme = '', themeGradient }: Record<string, string>): (w: Weak) => boolean {
  const theirs = themeGradient ? undefined : DISCORDS[theme]
  if (!theirs) return () => false
  const sheet = fs.readFileSync(new URL(`../web/src/theme-discord-${theme}.css`, import.meta.url), 'utf8')
  const known = theirs.map(([name, only]) => ({ only, ink: new RegExp(`${name}: (#[0-9a-f]{6});`).exec(sheet)![1] }))
  return (w) => known.some(({ ink, only }) => ink === w.ink && (!only || only.test(w.at)))
}

/** What stands on the page too faint to read: words under 4.5 to 1 (large ones under 3), or with `more` 7 and 4.5, signs under `sign`, but for what is `meant` to be faint. */
export async function weakInk(p: Page, of: { sign?: number; meant?: string[]; more?: boolean } = {}): Promise<Weak[]> {
  const found = await readInk(p, of)
  if (!found.length) return found
  // A page still on its way is read over what it passes: what is faint is so a moment later too.
  await p.waitForTimeout(400)
  const still = new Set((await readInk(p, of)).map((w) => `${w.at} ${w.ink} ${w.ground}`))
  return found.filter((w) => still.has(`${w.at} ${w.ink} ${w.ground}`))
}
async function readInk(p: Page, { sign = 0, meant = [] as string[], more = false } = {}): Promise<Weak[]> {
  const { width } = p.viewportSize()!
  const seen: Seen[] = await p.evaluate(([signs, meant, more]) => {
    const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    const known = new Map<string, [number, number, number, number]>()
    const rgba = (colour: string) => { let v = known.get(colour); if (!v) { c.clearRect(0, 0, 1, 1); c.fillStyle = '#000'; c.fillStyle = colour; c.fillRect(0, 0, 1, 1); const d = c.getImageData(0, 0, 1, 1).data; v = [d[0]!, d[1]!, d[2]!, d[3]! / 255]; known.set(colour, v) } return v }
    const through = (el: Element) => { let o = 1; for (let e: Element | null = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o }
    const named = (el: Element) => { const own = (e: Element) => `${e.localName}${[...e.classList].slice(0, 3).map((n) => `.${n}`).join('')}`; const up = el.classList.length ? el.parentElement?.closest('[class]') : el.closest('[class]'); return `${up && up !== el ? `${own(up)} ` : ''}${own(el)}` }
    // A mark the pointer passes through is asked for as if it stopped there, so what lies over it still hides it.
    const shows = (el: Element, x: number, y: number) => {
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false
      const own = el as HTMLElement, had = own.style.pointerEvents
      own.style.setProperty('pointer-events', 'auto', 'important')
      const hit = document.elementFromPoint(x, y)
      own.style.pointerEvents = had
      return Boolean(hit && (hit === el || el.contains(hit)))
    }
    const cut = (el: Element, r: DOMRect) => { let [l, t, right, b] = [r.left, r.top, r.right, r.bottom]; for (let e: Element | null = el; e; e = e.parentElement) { const s = getComputedStyle(e); if (s.overflowX === 'visible' && s.overflowY === 'visible') continue; const box = e.getBoundingClientRect(); if (s.overflowX !== 'visible') { l = Math.max(l, box.left); right = Math.min(right, box.right) } if (s.overflowY !== 'visible') { t = Math.max(t, box.top); b = Math.min(b, box.bottom) } if (s.position === 'fixed') break } return [l, t, right - l, b - t] as [number, number, number, number] }
    const faint = [':disabled', '[aria-disabled="true"]', '[inert]', ...meant].join(', '), off = (el: Element) => Boolean(el.closest(faint))
    const out: Seen[] = []
    const add = (el: Element, what: string, ink: string, size: CSSStyleDeclaration, boxes: DOMRect[]) => {
      if (ink === 'transparent' || size.backgroundClip === 'text' || off(el)) return
      const o = through(el), v = rgba(ink), rects = boxes.map((r) => cut(el, r)).filter(([x, y, w, h]) => w > 3 && h > 5 && shows(el, x + w / 2, y + h / 2))
      if (o < 0.05 || v[3] === 0 || !rects.length) return
      const px = parseFloat(size.fontSize), large = px >= 24 || (px >= 18.6 && Number(size.fontWeight) >= 700)
      out.push({ kind: 'words', what: what.trim().replace(/\s+/g, ' ').slice(0, 40), ink: [v[0], v[1], v[2], v[3] * o], least: more ? (large ? 4.5 : 7) : large ? 3 : 4.5, rects, at: named(el) })
    }
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const el = n.parentElement!, words = n.textContent!
      if (!/[\p{L}\p{N}]/u.test(words) || el.closest('script, style, svg, .visually-hidden') || !el.checkVisibility({ visibilityProperty: true })) continue
      const range = document.createRange(); range.selectNodeContents(n)
      const s = getComputedStyle(el); add(el, words, s.webkitTextFillColor, s, [...range.getClientRects()])
    }
    for (const el of document.querySelectorAll<HTMLInputElement>('input, textarea')) {
      if (!el.checkVisibility({ visibilityProperty: true }) || /checkbox|radio|range|color|file/.test(el.type)) continue
      const s = getComputedStyle(el, el.value ? null : '::placeholder'), r = el.getBoundingClientRect(), own = getComputedStyle(el), words = el.value || el.placeholder
      // Picked words are drawn in the browser's own two colours.
      if (!words || (el === document.activeElement && el.selectionStart !== el.selectionEnd)) continue
      const [l, t] = [parseFloat(own.paddingLeft), parseFloat(own.paddingTop)]
      add(el, words, s.webkitTextFillColor, own, [new DOMRect(r.left + l, r.top + t, Math.min(r.width - l, 40), Math.min(r.height - t, 20))])
    }
    if (signs) for (const el of document.querySelectorAll('svg')) {
      if (!el.checkVisibility({ visibilityProperty: true }) || off(el) || el.parentElement?.closest('svg') || through(el) < 0.05) continue
      const r = el.getBoundingClientRect(), [x, y, w, h] = cut(el, r)
      if (r.width < 8 || r.width > 40 || w < r.width - 1 || h < r.height - 1 || !shows(el, x + w / 2, y + h / 2)) continue
      out.push({ kind: 'sign', what: el.closest('[aria-label]')?.getAttribute('aria-label') ?? '', ink: [0, 0, 0, 1], least: signs, rects: [[x, y, w, h]], at: named(el) })
    }
    return out
  }, [sign, meant, more] as const)
  const drawn = sign ? await shot(p, width) : null
  const bare = await p.addStyleTag({ content: '*, ::before, ::after, ::placeholder { -webkit-text-fill-color: transparent !important; text-decoration-color: transparent !important; text-shadow: none !important; transition: none !important }' })
  const ground = await shot(p, width)
  await bare.evaluate((el) => (el as Element).remove())
  const weak = new Map<string, Weak>()
  for (const one of seen) for (const rect of one.rects) {
    let ink: Colour, under: Colour
    if (one.kind === 'sign') {
      const all = pixels(drawn!, rect), [x, y, w, h] = rect
      if (!all.length) continue
      under = middle([...pixels(drawn!, [x - 2, y, 2, h]), ...pixels(drawn!, [x + w, y, 2, h]), ...pixels(drawn!, [x, y - 2, w, 2])].concat(all.slice(0, 1)))
      ink = all.reduce((best, now) => (ratioOf(now, under) > ratioOf(best, under) ? now : best))
    } else {
      const all = pixels(ground, rect, 2)
      if (!all.length) continue
      under = middle(all)
      const a = one.ink[3]
      ink = [0, 1, 2].map((i) => one.ink[i]! * a + under[i]! * (1 - a)) as Colour
    }
    const ratio = Math.round(ratioOf(ink, under) * 100) / 100
    if (ratio >= one.least) continue
    const key = `${one.kind} ${one.at} ${hex(ink)} ${hex(under)}`
    if (!weak.has(key)) weak.set(key, { kind: one.kind, what: one.what, ratio, ink: hex(ink), ground: hex(under), at: one.at })
  }
  return [...weak.values()].sort((a, b) => a.ratio - b.ratio)
}
