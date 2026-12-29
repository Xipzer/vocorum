// What stands at the edge of its card, and what stands a hair beside the line of its card's other rows
// (edges-walk.browser.test.ts). Read off the page as it is drawn, whatever its rules say.
import type { Page } from 'playwright-core'
import { SELECTORS } from './met-rules-kit.ts'

export type Side = 'left' | 'right' | 'top' | 'bottom'
type Box = [x: number, y: number, width: number, height: number]
/** Something drawn nearer to the edge around it than `need`. */
export type Near = { /** The ground comes only under a mouse, a finger or a hold. */ lit?: true; side: Side; by: number; need: number; kind: 'words' | 'sign' | 'control'; what: string; words: string; card: string; box: Box; around: Box }
/** Two rows of one card whose first thing, whose words or whose last thing do not stand on one line. */
export type Beside = { line: 'start' | 'words' | 'end'; by: number; what: string; words: string; others: string[]; card: string; box: Box; from: Box; around: Box }

/** Runs in the page: `litBoxes` says what has a ground of its own only under a mouse or a finger, as the sheets have it (the rule that
 *  counts most, which can take it away again), and how far it goes: a held row's can stand out round it (hold-row.css). */
const LIT = `(() => {
  if (window.litBoxes) return
  ${SELECTORS}
  const HELD = '[data-pressing]', all = []
  const weight = (s) => {
    let n = 0
    for (let i = 0; i < s.length;) {
      if (s[i] === ':') {
        let end = i + 1
        while (end < s.length && /[\\w-]/.test(s[end])) end++
        const called = s.slice(i + 1, end)
        if (s[end] !== '(') { n += 100; i = end; continue }
        let deep = 1, at = end + 1
        while (deep) { if (s[at] === '(') deep++; if (s[at] === ')') deep--; at++ }
        n += called === 'where' ? 0 : /^(is|not|has)$/.test(called) ? Math.max(...split(s.slice(end + 1, at - 1), ',').map(weight)) : 100
        i = at; continue
      }
      if (s[i] === '[') { n += 100; i = s.indexOf(']', i) + 1; continue }
      if (s[i] === '#') n += 10000; else if (s[i] === '.') n += 100; else if (/[a-z]/i.test(s[i]) && (i === 0 || /[\\s>+~]/.test(s[i - 1]))) n += 1
      i++
    }
    return n
  }
  const read = (list, media, around) => {
    for (const rule of list) {
      const kind = rule.constructor.name
      if (kind === 'CSSMediaRule') read(rule.cssRules, [...media, rule.media.mediaText], around)
      else if (kind === 'CSSSupportsRule') { if (CSS.supports(rule.conditionText)) read(rule.cssRules, media, around) }
      else if (kind === 'CSSContainerRule' || kind === 'CSSLayerBlockRule') read(rule.cssRules, media, around)
      else if (kind === 'CSSStyleRule') {
        const own = split(rule.selectorText, ',').flatMap((one) => around.length ? around.map((up) => one.includes('&') ? one.replaceAll('&', up) : up + ' ' + one) : [one])
        const ground = rule.style.getPropertyValue('background') || rule.style.getPropertyValue('background-color')
        if (ground) for (const one of own) {
          const how = one.includes('::') ? null : one.includes(HELD) ? 'held' : /:active/.test(one) ? 'active' : /:hover/.test(one) ? 'hover' : null
          if (how) all.push({ how, media, none: /^(none|transparent|initial|inherit|unset|rgba\\(0, 0, 0, 0\\))/.test(ground), weight: weight(one), mouse: one.includes('[data-hover'), is: plain(one.split(HELD).join(''), false, false) })
        }
        if (rule.cssRules.length) read(rule.cssRules, media, own)
      }
    }
  }
  for (const sheet of document.styleSheets) { try { read(sheet.cssRules, [], []) } catch {} }
  const reach = (el) => {
    const b = el.getBoundingClientRect(), had = el.hasAttribute('data-pressing')
    if (!had) el.setAttribute('data-pressing', '')
    let left = 0, right = 0, top = 0, bottom = 0
    for (const one of getComputedStyle(el).boxShadow.split(/,(?![^(]*\\))/)) {
      const [x = 0, y = 0, blur = 0, spread = 0] = (one.replace(/\\([^)]*\\)/g, '').match(/-?[\\d.]+px/g) ?? []).map(parseFloat)
      if (blur > 1 || one.includes('inset')) continue
      left = Math.max(left, spread - x); right = Math.max(right, spread + x); top = Math.max(top, spread - y); bottom = Math.max(bottom, spread + y)
    }
    if (!had) el.removeAttribute('data-pressing')
    return new DOMRect(b.x - left, b.y - top, b.width + left + right, b.height + top + bottom)
  }
  window.litBoxes = () => {
    const mouse = matchMedia('(hover: hover)').matches, out = new Map(), won = { hover: new Map(), active: new Map(), held: new Map() }
    for (const r of all) if ((mouse || !r.mouse) && r.media.every((m) => matchMedia(m).matches)) {
      let these = []
      try { these = document.querySelectorAll(r.is) } catch {}
      // A row with nothing to do for a hold does not light.
      for (const el of these) if ((won[r.how].get(el)?.weight ?? 0) <= r.weight && !(r.how === 'held' && el.matches('.hold-row:not([data-hold])'))) won[r.how].set(el, r)
    }
    // The cells of a table light as one row.
    const row = (el) => el.matches('td, th') && [...el.parentElement.children].every((one) => won.hover.has(one)) ? el.parentElement : el
    for (const how of ['held', 'active', 'hover']) for (const [el, r] of won[how]) if (!r.none && !out.has(el)) out.set(el, how === 'held' ? reach(el) : row(el).getBoundingClientRect())
    return out
  }
})()`

/** Runs in the page. */
export const readEdges = (): { near: Near[]; beside: Beside[] } => {
  // First: it lights rows for a moment, and WebKit then moves what it had left where it stood before the window changed.
  const lit = (window as unknown as { litBoxes?: () => Map<Element, DOMRect> }).litBoxes?.() ?? new Map<Element, DOMRect>()
  const px = (v: string) => parseFloat(v) || 0
  const styles = new Map<Element, CSSStyleDeclaration>()
  const css = (el: Element) => { let s = styles.get(el); if (!s) styles.set(el, s = getComputedStyle(el)); return s }
  const rects = new Map<Element, DOMRect>()
  const rect = (el: Element) => { let r = rects.get(el); if (!r) rects.set(el, r = el.getBoundingClientRect()); return r }
  const name1 = (el: Element): string => { for (let up: Element | null = el; up && up !== document.body; up = up.parentElement) if (up.classList.length) return `.${up.classList[0]}`; return el.localName }
  const name = (el: Element) => { const own = [...el.classList].filter((c) => !/\d{3}/.test(c)).slice(0, 2).map((c) => `.${c}`).join(''); return own ? `${el.localName}${own}` : `${el.parentElement && el.parentElement !== document.body ? `${name1(el.parentElement)} > ` : ''}${el.localName}` }
  const say = (el: Element) => ((el as HTMLElement).innerText || el.getAttribute('aria-label') || el.closest('[aria-label]')?.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 60)
  const round = (n: number) => Math.round(n * 10) / 10
  const boxed = (r: DOMRect): [number, number, number, number] => [round(r.x), round(r.y), round(r.width), round(r.height)]
  const OTHERS = '.visually-hidden, .xterm, iframe, .katex, [inert], .skip-link, .sheet-way-out, script, style, noscript, template'
  const shown = (el: Element) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true })

  // --- a ground, a border or a ring of its own
  const pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
  const colours = new Map<string, number[]>()
  const rgba = (colour: string) => { let v = colours.get(colour); if (!v) { pen.clearRect(0, 0, 1, 1); pen.fillStyle = '#0000'; pen.fillStyle = colour; pen.fillRect(0, 0, 1, 1); const d = pen.getImageData(0, 0, 1, 1).data; colours.set(colour, v = [d[0]!, d[1]!, d[2]!, d[3]! / 255]) } return v }
  const grounds = new Map<Element, number[]>()
  const ground = (el: Element | null): number[] => {
    if (!el) return [0, 0, 0]
    let g = grounds.get(el)
    if (!g) { const own = rgba(css(el).backgroundColor), under = own[3]! < 1 ? ground(el.parentElement) : own; grounds.set(el, g = [0, 1, 2].map((i) => own[i]! * own[3]! + under[i]! * (1 - own[3]!))) }
    return g
  }
  const painted = new Map<Element, boolean>()
  const hasGround = (el: Element) => {
    let yes = painted.get(el)
    if (yes === undefined) {
      const s = css(el), own = rgba(s.backgroundColor)[3]! > 0.01, under = ground(el.parentElement)
      const floats = /fixed|absolute/.test(s.position) && (s.boxShadow !== 'none' || px(s.borderTopLeftRadius) > 0)
      yes = s.display !== 'contents' && (own && (floats || ground(el).some((v, i) => Math.abs(v - under[i]!) >= 1.5)) || s.backgroundImage !== 'none' && s.backgroundClip !== 'text' && !/^(-webkit-)?mask/.test(s.backgroundImage))
      painted.set(el, yes)
    }
    return yes
  }
  /** A ring or a line drawn as a shadow, on that side. */
  const ringed = (shadow: string, side: string) => shadow !== 'none' && shadow.split(/,(?![^(]*\))/).some((layer) => {
    const colour = /^\s*((?:rgba?|color|oklab|oklch|hsla?|lab|lch)\([^)]*\))/.exec(layer)?.[1]
    if (colour && rgba(colour)[3]! < 0.03) return false
    const [x = 0, y = 0, blur = 0, spread = 0] = (layer.replace(colour ?? '', '').match(/-?[\d.]+px/g) ?? []).map(parseFloat)
    if (blur > 1) return false
    const inset = layer.includes('inset') ? 1 : -1
    return spread > 0 || (side === 'left' ? x * inset > 0 : side === 'right' ? x * inset < 0 : side === 'top' ? y * inset > 0 : y * inset < 0)
  })
  const WAY = { left: 'Left', right: 'Right', top: 'Top', bottom: 'Bottom' } as const
  const lined = (s: CSSStyleDeclaration, side: keyof typeof WAY) => {
    const get = (what: string) => (s as unknown as Record<string, string>)[`border${WAY[side]}${what}`]!
    return px(get('Width')) > 0 && get('Style') !== 'none' && rgba(get('Color'))[3]! > 0.03 || ringed(s.boxShadow, side)
  }
  const under = new Map<Element, CSSStyleDeclaration[]>()
  /** What a card draws over all of itself in a layer of its own. */
  const layers = (el: Element) => {
    let all = under.get(el)
    if (!all) under.set(el, all = ['::before', '::after'].map((one) => getComputedStyle(el, one)).filter((s) => s.content !== 'none' && s.content !== 'normal' && s.position === 'absolute' && (['top', 'right', 'bottom', 'left'] as const).every((k) => s[k] !== 'auto' && Math.abs(px(s[k])) <= 2)))
    return all
  }
  /** How far its ground goes on beyond that side, in a layer as wide as itself that begins outside and reaches it, its own or that
   *  of something in it: a message that failed is red into the gap over it (error-row.css). */
  const beyond = (el: Element, side: keyof typeof WAY) => {
    if (css(el).position === 'static') return 0
    const across = side === 'left' || side === 'right'
    const holds = (inner: Element) => { for (let up: Element | null = inner; up && up !== el; up = up.parentElement) if (css(up).position !== 'static') return false; return true }
    return Math.max(0, ...[el, ...el.querySelectorAll('*')].filter((one) => one === el || holds(one)).flatMap((one) => ['::before', '::after'].map((layer) => {
      const s = getComputedStyle(one, layer), out = -px(s[side])
      if (s.content === 'none' || s.content === 'normal' || s.position !== 'absolute' || out <= 0 || Number(s.opacity) <= 0.03) return 0
      if ((across ? [s.top, s.bottom] : [s.left, s.right]).some((v) => px(v) > 2) || px(across ? s.width : s.height) < out - 0.5) return 0
      return s.backgroundImage !== 'none' || rgba(s.backgroundColor)[3]! > 0.03 ? out : 0
    })))
  }
  const edgeOf = (el: Element, side: keyof typeof WAY) => hasGround(el) || lined(css(el), side) || layers(el).some((s) => rgba(s.backgroundColor)[3]! > 0.03 && Number(s.opacity) > 0.03 || lined(s, side))

  // --- what is drawn: every line of words, every sign and every control with a ground of its own
  const scrolls = (el: Element, way: 'x' | 'y') => /auto|scroll/.test(way === 'x' ? css(el).overflowX : css(el).overflowY) && (way === 'x' ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight) > 1
  const inner = (el: Element) => { const r = rect(el), h = el as HTMLElement; return new DOMRect(r.x + el.clientLeft, r.y + el.clientTop, h.clientWidth || r.width, h.clientHeight || r.height) }
  const cuts = (el: Element) => css(el).overflowX !== 'visible' || css(el).overflowY !== 'visible'
  const seen = (r: DOMRect, el: Element, words: boolean) => {
    let { left, right, top, bottom } = r, at = words && cuts(el) ? 'static' : css(el).position
    for (let up = words ? el : el.parentElement; up && up !== document.documentElement; up = up.parentElement) {
      if (up !== el && at === 'fixed') break
      const s = css(up)
      if (up !== el && at === 'absolute' && s.position === 'static' && s.transform === 'none' && s.contain === 'none') continue
      if (cuts(up) && s.display !== 'inline') { const b = inner(up); if (s.overflowX !== 'visible') { left = Math.max(left, b.left); right = Math.min(right, b.right) } if (s.overflowY !== 'visible' && !scrolls(up, 'y')) { top = Math.max(top, b.top); bottom = Math.min(bottom, b.bottom) } }
      at = s.position
    }
    return new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top))
  }
  /** An icon's lines without the room its box keeps round them. */
  const ink = (el: Element) => {
    const whole = rect(el)
    if (el.localName !== 'svg') return whole
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
    for (const shape of el.querySelectorAll('path, circle, rect, ellipse, line, polyline, polygon, text, image, use')) {
      if (shape.closest('defs, mask, clipPath')) continue
      const r = shape.getBoundingClientRect()
      if (r.width + r.height > 0) { left = Math.min(left, r.left); top = Math.min(top, r.top); right = Math.max(right, r.right); bottom = Math.max(bottom, r.bottom) }
    }
    left = Math.max(left, whole.left); top = Math.max(top, whole.top); right = Math.min(right, whole.right); bottom = Math.min(bottom, whole.bottom)
    return right > left && bottom > top ? new DOMRect(left, top, right - left, bottom - top) : whole
  }
  type Thing = { el: Element; kind: Near['kind']; r: DOMRect; /** Its own box: an icon's is a little larger than what is drawn. */ box: DOMRect }
  const things: Thing[] = []
  /** Under another layer: a page behind a dialog, a row under a sheet. */
  const lost = new Map<Element, boolean>()
  // A ground can be a piece of its own, as large as what stands on it.
  const filled = (el: Element) => { const s = getComputedStyle(el, '::before'); return s.content !== 'none' && s.position === 'absolute' && [s.top, s.right, s.bottom, s.left].every((v) => px(v) === 0) && rgba(s.backgroundColor)[3]! > 0.9 && Number(s.opacity) > 0.9 }
  const covered = (el: Element, r: DOMRect): boolean => {
    const x = (Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2, y = (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2
    if (r.right <= 0 || r.left >= innerWidth || r.bottom <= 0 || r.top >= innerHeight || x < 0 || y < 0) {
      // Out of sight in a list that can be moved: as the list is.
      const up = el.parentElement
      if (!up || up === document.body) return false
      let yes = lost.get(up)
      if (yes === undefined) lost.set(up, yes = covered(up, rect(up)))
      return yes
    }
    // All that lies there, from the top: the dark behind a dialog lets a row be seen, and a sheet under that dark does not.
    for (const top of document.elementsFromPoint(x, y)) {
      if (top === el || top.contains(el) || el.contains(top)) return false
      for (let up: Element | null = top; up && !up.contains(el); up = up.parentElement) if (hasGround(up) || filled(up) || up.matches('img, video, canvas')) return true
    }
    return false
  }
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement!
    if (!node.textContent!.trim() || el.closest(OTHERS) || el.closest('svg') || !shown(el)) continue
    const range = document.createRange()
    range.selectNodeContents(node)
    for (const whole of range.getClientRects()) if (whole.width > 1 && whole.height > 6) { const r = seen(whole, el, true); if (r.width > 1.5 && r.height > 5 && !covered(el, r)) things.push({ el, kind: 'words', r, box: r }) }
  }
  for (const el of document.querySelectorAll('svg, img, video, input:not([type=hidden], [type=file]), select, textarea, button, a, .button, .avatar, [role=switch], [role=checkbox], [role=radio]')) {
    if (el.parentElement?.closest('svg') || el.closest(OTHERS) || !shown(el)) continue
    const whole = rect(el)
    if (whole.width < 5 || whole.height < 5) continue
    const picture = el.matches('svg, img, video, .avatar')
    if (picture ? whole.width > 64 || whole.height > 64 : !edgeOf(el, 'left') && !(el.matches('[type=checkbox], [type=radio]') && css(el).appearance !== 'none')) continue
    const drawn = picture ? ink(el) : whole, r = seen(drawn, el, false)
    if (r.width > drawn.width * 0.4 && r.height > drawn.height * 0.4 && !covered(el, r)) things.push({ el, kind: picture ? 'sign' : 'control', r, box: seen(whole, el, false) })
  }

  // --- the nearest box around it with an edge on that side
  const PILL = 'button, .button, .icon-button, .badge, .chip, .tag, .bot-tag, code, kbd, td, th, input, select, mark, time, [role=tab], [role=option], [role=switch]'
  const SIDES = ['left', 'right', 'top', 'bottom'] as const
  const within = (r: DOMRect, b: DOMRect, across: boolean) => { const at = across ? (r.left + r.right) / 2 : (r.top + r.bottom) / 2; return across ? at >= b.left && at <= b.right : at >= b.top && at <= b.bottom }
  /** `under`: only a box that lights under a mouse or a finger, where it is the nearest. */
  const around = (t: Thing, side: keyof typeof WAY, under = false): { el: Element | null; b?: DOMRect; by: number } | null => {
    const across = side === 'left' || side === 'right'
    for (let up = t.kind === 'words' ? t.el : t.el.parentElement; up && up !== document.documentElement; up = up.parentElement) {
      const s = css(up), b = under && lit.get(up) || rect(up)
      if (s.display === 'contents' || !b.width || (s.display === 'inline' && up.getClientRects().length > 1)) continue
      if (!within(t.r, b, across)) { if (!across && cuts(up)) return null; if (s.position === 'fixed') break; continue }
      // What scrolls ends wherever it was left, what is folded wherever it is cut.
      if (scrolls(up, across ? 'x' : 'y') && (side === 'left' ? up.scrollLeft > 0 : side === 'right' ? up.scrollLeft + up.clientWidth < up.scrollWidth - 1 : side === 'top' ? up.scrollTop > 0 : up.scrollTop + up.clientHeight < up.scrollHeight - 1)) return null
      if (side === 'bottom' && /hidden|clip/.test(s.overflowY) && up.scrollHeight > up.clientHeight + 1) return null
      if (under && !lit.has(up) && edgeOf(up, side)) return null
      if (under ? lit.has(up) : edgeOf(up, side)) {
        const by = side === 'left' ? t.r.left - b.left : side === 'right' ? b.right - t.r.right : side === 'top' ? t.r.top - b.top : b.bottom - t.r.bottom
        // Eight is the most that is asked anywhere.
        return { el: up, b, by: under || by >= 8 ? by : by + beyond(up, side) }
      }
      if (s.position === 'fixed') break
    }
    if (under) return null
    if (t.r.right < 0 || t.r.left > innerWidth || !across) return null
    return { el: null, by: side === 'left' ? t.r.left : innerWidth - t.r.right }
  }
  /** A button that has a ground only under a mouse or a finger: that keeps off the edge as well. */
  const bare = [...lit].flatMap(([el, b]): Thing[] => {
    if (!el.matches('button, a, summary, label, [role=button]') || edgeOf(el, 'left') || el.closest(OTHERS) || !shown(el)) return []
    const r = seen(b, el, false)
    return r.width > 8 && r.height > 8 && !covered(el, r) ? [{ el, kind: 'control', r, box: r }] : []
  })
  const near = new Map<string, Near>()
  for (const [all, under] of [[things, false], [lit.size ? things : [], true], [bare, false]] as const) for (const t of all) {
    // A letter in its circle is a picture.
    if (t.kind === 'words' && t.el.closest('.avatar')) continue
    const at = SIDES.map((side) => around(t, side, under)), one0 = at[0]?.el ? rect(at[0].el) : null
    // A picture, a row or a field from edge to edge is meant so; a mark or a button on a corner stands there on purpose.
    if (t.kind !== 'words' && one0 && t.r.width >= one0.width * (all === bare ? 0.75 : 0.9) && at[0]!.by >= -1) continue
    let corner = false
    for (let up: Element | null = t.el; up && up !== at[0]?.el; up = up.parentElement) if (css(up).position === 'absolute') { corner = true; break }
    const icon = t.kind === 'control' && !(t.el as HTMLElement).innerText?.trim() && t.r.width <= 44
    SIDES.forEach((side, i) => {
      const one = at[i]
      if (!one || (corner && one.by < 0)) return
      const across = i < 2, b = one.b ?? new DOMRect(0, 0, innerWidth, innerHeight), least = Math.min(b.width, b.height)
      // What is itself a pill, a button or a badge has room by its own size; a name or a piece of code in a sentence by the sentence.
      const small = least <= 56 || one.el?.matches(PILL), inline = one.el && css(one.el).display === 'inline'
      let need = inline ? 1 : small ? (t.kind === 'words' ? Math.min(8, Math.round(least / 4)) : 1) : across ? 8 : 4
      if (corner || icon || (all === bare && !small)) need = Math.min(need, 4)
      if (one.by >= need - 0.3 || (!across && small)) return
      const pressed = under || all === bare, what = name(t.el), card = one.el ? name(one.el) : 'the window', key = `${side} ${what} ${card} ${pressed}`, was = near.get(key)
      if (!was || was.by > one.by) near.set(key, { ...(pressed && { lit: true as const }), side, by: round(one.by), need, kind: t.kind, what, words: say(t.el), card, box: boxed(t.r), around: boxed(b) })
    })
  }

  // --- the rows of one card
  type Reach = [from: number, to: number]
  type Row = { t: Thing; /** Where it begins and ends: words at one place, an icon anywhere between its box and its lines. */ left: Reach; right: Reach; /** What is on a line with it all the same: a button's own words, an icon's button. */ also: { left: Reach[]; right: Reach[] }; mid: number }
  const cards = new Map<Element, Row[]>(), boxes = new Map<Element, Row>()
  const FLOWS = 'code, pre, table, kbd, .markdown, [contenteditable]'
  for (const t of things) {
    if (t.el.closest(FLOWS)) continue
    const press = t.kind === 'words' ? null : t.el.closest('button, a'), room = press && press !== t.el ? rect(press) : null
    let row: Row = { t, left: [t.box.left, t.r.left], right: [t.r.right, t.box.right], also: { left: room ? [[room.left, room.left]] : [], right: room ? [[room.right, room.right]] : [] }, mid: (t.r.left + t.r.right) / 2 }
    for (let el: Element | null = t.el, last: Element | null = null; el && el !== document.body; last = el, el = el.parentElement) {
      // What floats over the page (a red pill, a notice) is no row of it.
      if (last && (css(last).position === 'fixed' || (css(last).position === 'absolute' && css(last).boxShadow !== 'none'))) break
      const b = rect(el)
      if (el === t.el && t.kind !== 'words' || !b.width || !within(t.r, b, true) || !(edgeOf(el, 'left') && edgeOf(el, 'right'))) continue
      if (b.width >= 160 && b.height >= 60) { const all = cards.get(el) ?? []; if (!all.includes(row)) cards.set(el, [...all, row]); break }
      // A button, a pill or a field with all in it is one thing of the card round it.
      const was = boxes.get(el)
      if (was) { was.also.left.push(row.left, ...row.also.left); was.also.right.push(row.right, ...row.also.right); row = was; continue }
      const r = seen(b, el, false)
      boxes.set(el, row = { t: { el, kind: 'control', r, box: r }, left: [r.left, r.left], right: [r.right, r.right], also: { left: [row.left, ...row.also.left], right: [row.right, ...row.also.right] }, mid: (r.left + r.right) / 2 })
    }
  }
  const beside: Beside[] = []
  const gap = ([a0, a1]: Reach, [b0, b1]: Reach) => Math.max(0, a0 - b1, b0 - a1)
  for (const [card, all] of cards) {
    // The chat is no card: its start, its messages and its composer have each their own line.
    if (card.matches('.chat, .app')) continue
    // A control's own words and icons are part of it.
    const own = all.filter((o) => !all.some((c) => c !== o && c.t.kind === 'control' && c.t.el !== o.t.el && c.t.el.contains(o.t.el)))
    const rows: Row[][] = []
    for (const o of [...own].sort((a, b) => a.t.r.top - b.t.r.top)) {
      const row = rows.find((r) => r.some((x) => Math.min(x.t.r.bottom, o.t.r.bottom) - Math.max(x.t.r.top, o.t.r.top) > Math.min(x.t.r.height, o.t.r.height) * 0.5))
      if (row) row.push(o); else rows.push([o])
    }
    const box = rect(card), starts: Row[] = [], words: Array<Row & { icon: Row }> = [], ends: Row[] = []
    // Centred words begin and end where their length leaves them: that is no line of the card.
    const centred = (o: Row) => {
      if (o.t.kind !== 'words') return false
      let block = o.t.el
      while (css(block).display === 'inline' && block.parentElement) block = block.parentElement
      const middle = css(block).textAlign === 'center', row = block.parentElement
      // A title no wider than its words, which its row puts in the middle.
      if (middle && row && /flex$/.test(css(row).display) && !css(row).flexDirection.startsWith('column') && css(row).justifyContent === 'center') block = row
      const s = css(block)
      return middle && o.t.r.left - rect(block).left - px(s.borderLeftWidth) - px(s.paddingLeft) > 0.9
    }
    // A tab or a row that begins at the card's own edge has no line with what stands inside.
    const flush = (o: Row, side: 'left' | 'right') => { const own = o.t.el.closest('button, a, [role=tab], [role=button]'); return own && card.contains(own) && Math.abs(rect(own)[side] - box[side]) < 3 }
    // Words side by side that go on in a next line end where they end, also where one line is enough.
    const broken = (o: Row) => { const strip = o.t.el.closest('button, a, [role=tab], [role=radio]')?.parentElement, s = strip && css(strip); return !!s && s.flexWrap === 'wrap' && /^(normal|flex-start|start)$/.test(s.justifyContent) }
    // And what stands at the end of its row begins where its length leaves it.
    const atEnd = (o: Row) => { const strip = o.t.el.closest('button, a')?.parentElement, s = strip && css(strip), round = strip?.parentElement; if (!s || !round || !/flex$/.test(s.display)) return false; const a = rect(strip), b = rect(round); return /^(flex-)?end$/.test(s.justifyContent) || (b.right - px(css(round).paddingRight) - a.right < 0.9 && a.left - b.left - px(css(round).paddingLeft) > 0.9 && a.left - b.left > b.right - a.right) }
    // Half under what floats over the list, what is drawn of its icon is out of sight before its words are: these do not begin the row.
    const led = (o: Row) => [...(o.t.el.closest('button, a, [role=button]')?.querySelectorAll('svg, svg *, img') ?? [])].some((el) => { const r = rect(el); return r.width > 4 && r.right <= o.t.r.left + 1 && shown(el) && covered(el, r) })
    for (const row of rows) {
      row.sort((a, b) => a.t.r.left - b.t.r.left)
      const first = row[0]!, last = row.reduce((m, o) => (o.t.r.right > m.t.r.right ? o : m))
      if (first.t.r.left - box.left < 80 && !flush(first, 'left') && !centred(first) && !atEnd(first) && !led(first)) starts.push(first)
      const next = first.t.kind === 'words' ? undefined : row.find((o) => o.t.kind === 'words' && o.t.r.left >= first.t.r.right - 1)
      if (next && next.t.r.left - first.t.r.right < 40) words.push({ ...next, icon: first })
      const before = row.filter((o) => o !== last && o.t.r.right <= last.t.r.left + 1).reduce((m, o) => Math.max(m, o.t.r.right), -Infinity)
      if (box.right - last.t.r.right < 72 && last.t.r.left - before >= 12 && Number.isFinite(before) && !flush(last, 'right') && !centred(last) && !broken(last)) ends.push(last)
    }
    for (const [line, list] of [['start', starts], ['words', words], ['end', ends]] as const) {
      const side = line === 'end' ? 'right' : 'left'
      const apart = (a: Row, b: Row) => {
        if (Math.abs(a.mid - b.mid) < 0.9) return 0
        // Two icons or two buttons of different size stand on one line by their middle or not at all, words after them by theirs.
        const unlike = (x: Row, y: Row) => Math.max(x.t.box.width, y.t.box.width) / Math.max(1, Math.min(x.t.box.width, y.t.box.width))
        if (line === 'start' && a.t.kind === b.t.kind && a.t.kind !== 'words' && unlike(a, b) > 1.6) return 0
        if (line === 'words' && unlike((a as (typeof words)[number]).icon, (b as (typeof words)[number]).icon) > 1.08) return 0
        // A sentence ends where it ends, and so do words that begin on one line; a number stands by its last figure.
        if (line === 'end' ? a.t.kind === 'words' && b.t.kind === 'words' && (Math.max(a.t.r.width, b.t.r.width) > 160 || Math.abs(a.t.r.left - b.t.r.left) < 1) : a.t.kind === 'words' && b.t.kind === 'words' && Math.max(a.t.r.width, b.t.r.width) < 16) return 0
        const by = gap(a[side], b[side])
        if (by < 0.9 || [a[side], ...a.also[side]].some((x) => [b[side], ...b.also[side]].some((y) => gap(x, y) < 0.9))) return 0
        // Words stand a hair inside the line of round corners and of an icon's box.
        return a.t.kind !== b.t.kind && by <= 2.6 ? 0 : by
      }
      const told = new Map<string, Beside>(), many = new Map<Row, number>((list as Row[]).map((a) => [a, (list as Row[]).filter((o) => apart(a, o) === 0).length]))
      for (const a of list as Row[]) for (const b of list as Row[]) {
        if (a === b) continue
        const by = apart(a, b)
        if (!by || by > 6.4) continue
        // The one that stands alone is named, beside those it should stand with.
        if (many.get(a)! > many.get(b)! || (many.get(a) === many.get(b) && a.t.r.top < b.t.r.top)) continue
        // Buttons and fields on one line by their edges are no nearer to words for that.
        if (a.t.kind === 'control' && many.get(a)! > 1 && b.t.kind !== 'control') continue
        const what = name(a.t.el), was = told.get(what), other = `${name(b.t.el)} "${say(b.t.el).slice(0, 30)}"`
        if (was) { if (!was.others.includes(other)) was.others.push(other); if (was.by >= by) continue }
        told.set(what, { line, by: round(by), what, words: say(a.t.el), others: was?.others ?? [other], card: name(card), box: boxed(a.t.r), from: boxed(b.t.r), around: boxed(box) })
      }
      beside.push(...told.values())
    }
  }
  return { near: [...near.values()], beside }
}
export const edges = async (p: Page) => { await p.evaluate(LIT); return p.evaluate(readEdges) }

/** Everything on the page that can be unfolded is: details, "3 more", a card's chevron. Not what opens a menu, a panel or another
 *  page. Says how many it opened; `folded` shuts them again. */
export const unfolded = async (p: Page): Promise<number> => {
  let n = 0
  // What one of them brings can have folds of its own.
  for (let round = 0; round < 3; round++) {
    const more = await p.evaluate(() => {
      const NOT = '[aria-haspopup], [role=menuitem], .composer *, .user-panel *, .side-title, .side-title *, .rail *, .call-bubble *, .strip-count, .preview-info-dot, .channel, .category *, .chat-header *, .settings-item.opens, :disabled'
      const kept = ((window as unknown as { unfoldedHere?: Element[] }).unfoldedHere ??= [])
      const shown = (el: Element) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      const folds = [...document.querySelectorAll<HTMLElement>('details:not([open]) > summary, [aria-expanded=false], button')].filter((el) => {
        if (kept.includes(el) || !shown(el) || el.matches(NOT)) return false
        if (el.matches('summary, [aria-expanded=false]')) return true
        return !el.hasAttribute('aria-expanded') && /^(Show (all|more|\d+ more)( [\w ]+)?|\d+ more( lines)?)$/i.test(el.innerText.trim())
      })
      for (const el of folds) { kept.push(el); el.click() }
      return folds.length
    })
    if (!more) break
    n += more
    await p.waitForTimeout(350)
  }
  return n
}
export const folded = (p: Page) => p.evaluate(async () => {
  const kept = ((window as unknown as { unfoldedHere?: HTMLElement[] }).unfoldedHere ?? []).reverse()
  for (const el of kept) if (el.isConnected && (el.matches('details[open] > summary, [aria-expanded=true]') || /^(Show (less|fewer))$/i.test(el.innerText.trim()))) { el.click(); await new Promise(requestAnimationFrame) }
  ;(window as unknown as { unfoldedHere?: HTMLElement[] }).unfoldedHere = []
})
