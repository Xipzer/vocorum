// The room under the last thing of every list, page, panel, sheet, dialog and menu, each at its very end (page-foot.browser.test.ts).
// Read off the page as it is drawn, whatever its rules say.
import type { Page } from 'playwright-core'

type Box = [x: number, y: number, width: number, height: number]
export type Foot = {
  /** What ends here, and the layer it is in. */ box: string; layer: string
  /** It has more than it shows, and is at its end. */ scrolls: boolean
  /** The lowest thing drawn in it. */ last: string; words: string; kind: 'words' | 'sign' | 'control' | 'card'
  /** Under it, to the edge of what is seen, and to the edge of what nothing covers. */ seen: number; free: number
  /** What covers the foot, or what the edge is. */ cover: string
  /** Whose foot it is: a page's at the foot of the screen, a sheet's that came up from there, one inside a card, or a bar that stands there while the rest goes by. */ of: 'page' | 'sheet' | 'card' | 'bar'
  /** Where the room comes from, from the inside out. */ from: string[]
  at: Box; around: Box; n: number
}

/** Runs in the page. `home`: the height of the home bar's room. */
const readFeet = async ({ home, rules, wait }: { home: number; rules: boolean; wait: number }): Promise<Foot[]> => {
  const px = (v: string) => parseFloat(v) || 0, round = (n: number) => Math.round(n * 10) / 10
  const frame = () => new Promise<void>((done) => { const late = setTimeout(done, 100); requestAnimationFrame(() => { clearTimeout(late); done() }) })
  const OUT = '.visually-hidden, .xterm, [inert], .skip-link, .sheet-way-out, .stage-glow, script, style, noscript, template'
  // What is said for a moment over the foot, and goes by itself.
  const PASSING = '.error-pill, .offline-pill, .snackbar, .notice'
  // What comes up from the foot of the screen, and a first screen, whose buttons stand there. In the middle of a window each is a card.
  const SHEET = '.sheet-layer.phone .sheet, .overlay > .modal, .login, .wsp-sheet, .dashboard-panel:not(.popout)'
  const shown = (el: Element) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true })
  const css = (el: Element) => getComputedStyle(el), rect = (el: Element) => el.getBoundingClientRect()
  const called = (el: Element) => [...el.classList].filter((c) => !/\d{3}/.test(c)).slice(0, 2).map((c) => `.${c}`).join('')
  const name = (el: Element): string => called(el) ? `${el.localName}${called(el)}` : el.parentElement && el.parentElement !== document.body ? `${[...el.parentElement.classList].slice(0, 1).map((c) => `.${c}`).join('') || el.parentElement.localName} > ${el.localName}` : el.localName
  const say = (el: Element) => ((el as HTMLElement).innerText || el.getAttribute('aria-label') || el.closest('[aria-label]')?.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ')

  // --- a ground or a line of its own
  const pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!, colours = new Map<string, number[]>()
  const rgba = (colour: string) => { let v = colours.get(colour); if (!v) { pen.clearRect(0, 0, 1, 1); pen.fillStyle = '#0000'; pen.fillStyle = colour; pen.fillRect(0, 0, 1, 1); const d = pen.getImageData(0, 0, 1, 1).data; colours.set(colour, v = [d[0]!, d[1]!, d[2]!, d[3]! / 255]) } return v }
  const ground = (el: Element | null): number[] => {
    if (!el) return [0, 0, 0]
    const own = rgba(css(el).backgroundColor), under = own[3]! < 1 ? ground(el.parentElement) : own
    return [0, 1, 2].map((i) => own[i]! * own[3]! + under[i]! * (1 - own[3]!))
  }
  const hasGround = (el: Element) => {
    const s = css(el), own = rgba(s.backgroundColor)[3]! > 0.02
    if (/^(contents|inline)$/.test(s.display) || !own && s.backgroundImage === 'none') return false
    if (!own) return s.backgroundClip !== 'text' && !/^(-webkit-)?mask/.test(s.backgroundImage)
    const under = ground(el.parentElement), here = ground(el)
    return here.some((v, i) => Math.abs(v - under[i]!) >= 1.5) || /fixed|absolute/.test(s.position) && (s.boxShadow !== 'none' || px(s.borderTopLeftRadius) > 0)
  }
  const hasLine = (el: Element) => {
    const s = css(el)
    if (s.display === 'inline') return false
    if (px(s.borderBottomWidth) > 0 && s.borderBottomStyle !== 'none' && rgba(s.borderBottomColor)[3]! > 0.03) return true
    return s.boxShadow !== 'none' && s.boxShadow.split(/,(?![^(]*\))/).some((one) => { const [, , blur = 9, spread = 0] = (one.replace(/\([^)]*\)/g, '').match(/-?[\d.]+px/g) ?? []).map(parseFloat); return blur <= 1 && spread > 0 && rgba(/\w+\([^)]*\)/.exec(one)?.[0] ?? '#0000')[3]! > 0.03 })
  }

  // --- the boxes
  const cuts = (el: Element) => { const s = css(el); return s.overflowY !== 'visible' }
  const inner = (el: Element) => { const r = rect(el); return { top: r.top + el.clientTop, bottom: r.top + el.clientTop + (el.clientHeight || r.height) } }
  /** How far down an element is seen: what is round it ends sooner. */
  const seenTo = (el: Element) => {
    let { top, bottom } = rect(el), at = css(el).position
    for (let up = el.parentElement; up && up !== document.documentElement; up = up.parentElement) {
      if (at === 'fixed') break
      const s = css(up)
      if (at === 'absolute' && s.position === 'static' && s.transform === 'none' && s.contain === 'none') continue
      if (cuts(up)) { const b = inner(up); top = Math.max(top, b.top); bottom = Math.min(bottom, b.bottom) }
      at = s.position
    }
    return { top: Math.max(0, top), bottom: Math.min(innerHeight, bottom) }
  }
  const LAYERS = '.sheet, .side-panel, [role=dialog], [role=alertdialog], [role=menu], [role=listbox], [popover], .settings-layer, .sidebar, .workspace-pop, .sheet-layer, .overlay, .lightbox, .wait-panel, .attach-sheet'
  const scrollable = (el: Element) => /auto|scroll/.test(css(el).overflowY) && !el.matches('textarea, pre, code, table, [contenteditable]')
  const floats = (el: Element) => { const s = css(el); return /fixed|absolute/.test(s.position) && rgba(s.backgroundColor)[3]! > 0.5 && (s.boxShadow !== 'none' || px(s.borderTopLeftRadius) >= 8) && !s.borderRadius.includes('%') }
  // Whatever lies over the page is met, also what lets a finger through.
  const reach = document.createElement('style')
  reach.textContent = '* { pointer-events: auto !important } .sheet { transition: none !important }'
  document.head.append(reach)
  // A sheet at half its height is read pulled up: before, its end is below the glass.
  const halves = [...document.querySelectorAll('.sheet.half')]
  for (const one of halves) one.classList.remove('half')
  const out: Foot[] = [], had: Array<[Element, number]> = []
  document.querySelectorAll('[data-foot]').forEach((el) => el.removeAttribute('data-foot'))
  try {
    const all = [...document.body.querySelectorAll('*')].filter((el) => el.clientHeight >= 80 && el.clientWidth >= 48 && !el.closest(OUT) && shown(el))
    // The dim round a sheet or a dialog is no box of its own.
    const boxes = all.filter((el) => (scrollable(el) || el.matches(LAYERS) || floats(el)) && !el.matches('.overlay, .sheet-layer'))
    // A layer is read with its lists at their end, also those too low to be read themselves.
    for (const box of document.body.querySelectorAll('*')) if (box.scrollHeight > box.clientHeight + 1 && box.clientHeight > 0 && scrollable(box) && shown(box)) had.push([box, box.scrollTop])
    // What comes as an end is in sight, an older page or a picture's own height, is gone to as well.
    const toEnds = async () => {
      for (let turn = 0; turn < 12; turn++) {
        let moved = false
        for (const [box] of had) { const was = box.scrollTop; box.scrollTo({ top: box.scrollHeight, behavior: 'instant' }); if (Math.abs(box.scrollTop - was) > 0.5) moved = true }
        await frame()
        if (!moved && turn > 0) break
      }
    }
    await toEnds()
    if (wait) { await new Promise((done) => setTimeout(done, wait)); await toEnds() }
    let things: Array<{ el: Element; r: DOMRect }> | null = null
    /** Everything drawn on the page, for what stands under a list. */
    const drawn = () => things ??= [...document.body.querySelectorAll('*')].flatMap((el) => {
      if (el.closest(OUT) || el.closest(PASSING) || el.parentElement!.closest('svg')) return []
      const r = rect(el)
      if (r.width < 2 || r.height < 1 || r.bottom < 0 || r.top > innerHeight) return []
      const words = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())
      return (words || el.matches('svg, img, video, canvas, input:not([type=hidden]), select, textarea') || hasGround(el) || hasLine(el) || px(css(el).borderTopWidth) > 0 && rgba(css(el).borderTopColor)[3]! > 0.03) && shown(el) ? [{ el, r }] : []
    })
    /** Whether the top of it is met between these two, nothing lies over it there, and it is of no other layer. */
    const metAt = (box: Element, one: { el: Element; r: DOMRect }, from: number, to: number) => {
      const own = one.el.closest(LAYERS)
      if (own && !own.contains(box)) return false
      const x = (Math.max(from, one.r.left) + Math.min(to, one.r.right)) / 2, top = document.elementFromPoint(x, Math.min(innerHeight - 1, Math.max(0, one.r.top + Math.min(3, one.r.height / 2))))
      return Boolean(top && (one.el.contains(top) || top.contains(one.el)))
    }
    for (const box of boxes) {
      const visible = seenTo(box), b = rect(box), left = Math.max(0, b.left), right = Math.min(innerWidth, b.right)
      if (visible.bottom - visible.top < 60 || right - left < 40) continue
      // Behind another layer.
      const at = [0.3, 0.5, 0.7, 0.9].map((part) => document.elementFromPoint((left + right) / 2, visible.top + (visible.bottom - visible.top) * part))
      if (!at.some((el) => el && (box.contains(el) || el.contains(box)))) continue
      /** What stands still at the foot while the rest goes by, or belongs to another layer. */
      const bar = (el: Element): Element | null => { for (let up: Element | null = el; up && up !== box; up = up.parentElement) { const s = css(up); if (s.position === 'fixed' || s.position === 'sticky' && s.bottom !== 'auto') return up } return null }
      const cutTo = (el: Element, r: { top: number; bottom: number }) => {
        let { top, bottom } = r
        for (let up: Element | null = el; up && up !== box; up = up.parentElement) if (cuts(up) && css(up).display !== 'inline') { const i = inner(up); top = Math.max(top, i.top); bottom = Math.min(bottom, i.bottom) }
        return { top, bottom }
      }
      let last: { el: Element; kind: Foot['kind']; r: DOMRect } | null = null
      const take = (el: Element, r: DOMRect, kind: Foot['kind'], from: Element | null) => {
        if (r.width <= 1 || r.height < 1 || r.right < left || r.left > right || last && r.bottom <= last.r.bottom + 0.4) return
        const seen = from ? cutTo(from, r) : r
        if (seen.bottom - seen.top < Math.min(1, r.height) || last && seen.bottom <= last.r.bottom + 0.4 || bar(el) || el.closest(OUT) || !shown(el)) return
        last = { el, kind, r: new DOMRect(r.x, seen.top, r.width, seen.bottom - seen.top) }
      }
      const words = document.createTreeWalker(box, NodeFilter.SHOW_TEXT)
      for (let node = words.nextNode(); node; node = words.nextNode()) {
        if (!node.textContent!.trim() || node.parentElement!.closest('svg, style, script')) continue
        const range = document.createRange()
        range.selectNodeContents(node)
        for (const r of range.getClientRects()) if (r.height > 5) take(node.parentElement!, r, 'words', node.parentElement)
      }
      for (const el of box.querySelectorAll('*')) {
        const r = rect(el)
        if (last && r.bottom <= (last as { r: DOMRect }).r.bottom + 0.4 || !r.width || !r.height) continue
        if (el.matches('svg, img, video, canvas, iframe')) { if (!el.parentElement!.closest('svg')) take(el, r, 'sign', el.parentElement); continue }
        // What fills its box to both sides, and to the foot or nearly all of its height, is its ground and not the last thing on it.
        if (el.closest('svg') || r.width >= right - left - 3 && (r.height >= (visible.bottom - visible.top) * 0.8 || r.bottom >= b.bottom - 1.5)) continue
        if (el.matches('input:not([type=hidden]), select, textarea, button') && (hasGround(el) || hasLine(el))) take(el, r, 'control', el.parentElement)
        else if ((hasGround(el) || hasLine(el)) && !boxes.some((one) => el.contains(one))) take(el, r, 'card', el.parentElement)
      }
      if (!last) continue
      const { el, kind, r } = last as { el: Element; kind: Foot['kind']; r: DOMRect }
      // The edge the eye meets under it: of the card it stands in, of the glass, or the next thing.
      const layer = box.closest(LAYERS) ?? document.body, sheet = box.closest(SHEET)
      let end = innerHeight, whose = 'the glass', behind = false
      for (let up: Element | null = el.parentElement; up && up !== document.documentElement; up = up.parentElement) if (hasGround(up) || hasLine(up)) { const low = rect(up).bottom - px(css(up).borderBottomWidth); if (low >= r.bottom - 0.5 && low < end - 0.5) { end = low; whose = name(up) } }
      let edge = end, cover = whose, bearer: Element | null = null
      if (home && edge > innerHeight - home) { edge = innerHeight - home; cover = 'the home bar' }
      const l = Math.max(r.left, left), w = Math.min(r.right, right), xs = [l + 6, (l + w) / 2, w - 6].filter((x) => x > left && x < right)
      for (const one of drawn()) if (one.r.top >= r.bottom - 1 && one.r.top < edge && one.r.left < w && one.r.right > l && !box.contains(one.el) && !one.el.contains(el) && metAt(box, one, l, w)) { edge = one.r.top; cover = `${name(one.el)}, under it`; bearer = one.el }
      for (let y = Math.floor(Math.min(edge, visible.bottom)) - 1; y > Math.max(visible.top, r.bottom - 48); y -= 2) for (const x of xs) {
        const top = document.elementFromPoint(x, y)
        if (!top || top.contains(box) || top.closest(PASSING)) continue
        let over: Element | null = box.contains(top) ? bar(top) : null
        if (!box.contains(top)) for (let up: Element | null = top; up && !up.contains(box); up = up.parentElement) if (hasGround(up) || up.matches('img, video, canvas, svg')) over = up
        if (over && y < edge) { const own = top.closest(LAYERS) ?? over.querySelector(LAYERS); if (own && !own.contains(box)) behind = true; const from = rect(over).top; edge = from > y - 2 ? Math.min(y, from) : y; cover = `${name(over)}, over it`; bearer = over }
      }
      if (behind) continue
      const from: string[] = []
      for (let up: Element | null = kind === 'words' ? el : el.parentElement, under = r.bottom, child: Element | null = kind === 'words' ? null : el; up; child = up, up = up.parentElement) {
        const s = css(up), low = rect(up).bottom, room = low - under
        if (room > 0.9) from.push(`${name(up)} ${round(room)}${px(s.paddingBottom) ? ` (padding ${round(px(s.paddingBottom))})` : ''}${child && px(css(child).marginBottom) ? ` (${name(child)} margin ${round(px(css(child).marginBottom))})` : ''}`)
        if (up === box) break
        under = low
      }
      const atGlass = /^the (glass|home bar)$/.test(cover), stands = rect(layer).bottom >= innerHeight - home - 1
      // A pager or a pill that lies over the end of a list, in a sheet and in a card as well.
      const lies = bearer && floats(bearer) && edge < visible.bottom - 1
      // Lists go by in it, and this is in none of them.
      const still = !scrollable(box) && boxes.some((one) => one !== box && box.contains(one) && scrollable(one)) && !boxes.some((one) => one !== box && one.contains(el) && scrollable(one))
      // Under the app's keyboard there is no home bar: the keys are the edge of a card.
      const typing = Boolean(box.closest('[data-kb-room]'))
      box.setAttribute('data-foot', String(out.length))
      out.push({ box: name(box), layer: layer === box ? '' : name(layer), scrolls: had.some(([one]) => one === box), last: name(el), words: say(el).slice(-60), kind, seen: round(end - r.bottom), free: round((typing && cover === 'the home bar' ? end : edge) - r.bottom), cover, of: typing ? 'card' : still ? 'bar' : atGlass ? sheet ? 'sheet' : 'page' : lies || bearer && stands && !sheet ? 'page' : 'card', from: rules ? from : [], at: [round(r.x), round(r.y), round(r.width), round(r.height)], around: [round(b.x), round(visible.top), round(b.width), round(visible.bottom - visible.top)], n: out.length })
    }
  } finally {
    for (const one of halves) one.classList.add('half')
    for (const [box, top] of had.reverse()) box.scrollTo({ top, behavior: 'instant' })
    reach.remove()
  }
  return out
}
/** The room under the last thing of a page above all that covers its end, and of a sheet above the glass, or the home bar where that takes more. What
 *  only a measuring eye sees, up to `EYE`, is no fault. In a card nothing is nearer to the edge than a menu's rows to the menu's. */
export const ROOM = 24, EYE = 4, INSET = 8
/** How much is missing to that. A bar may stand on the home bar's room itself, as the message box does. */
export const missing = (one: Foot, home: number) => one.of === 'page' ? ROOM - EYE - one.free : one.of === 'sheet' ? Math.max(ROOM, home) - EYE - one.seen : (one.cover === 'the home bar' ? -EYE : INSET) - one.free
/** `home`: the height of the home bar's room. What falls short is read a second time, at rest: a pill that points further down goes at the end of a list. */
export const feet = async (p: Page, home: number, rules = false) => {
  const first = await p.evaluate(readFeet, { home, rules, wait: 0 })
  return first.some((one) => missing(one, home) > 0) ? await p.evaluate(readFeet, { home, rules, wait: 400 }) : first
}

/** A picture of the page with that box and all in it at the end, the last thing and the free edge drawn round. */
export const footShot = async (p: Page, foot: Foot, file: string) => {
  const back = await p.evaluateHandle(async (n) => {
    const box = document.querySelector(`[data-foot="${n}"]`), had: Array<[Element, number]> = []
    if (box) for (const el of [box, ...box.querySelectorAll('*')]) if (/auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1) { had.push([el, el.scrollTop]); el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }) }
    await new Promise(requestAnimationFrame)
    return had
  }, foot.n)
  await p.screenshot({ path: file }).catch(() => {})
  await back.evaluate((had) => { for (const [el, top] of had.reverse()) el.scrollTo({ top, behavior: 'instant' }) })
}
