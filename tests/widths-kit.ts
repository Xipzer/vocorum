// What stands wrong on a page at one width: words cut without "…", things over one another, a control he cannot reach,
// a page that goes sideways, a lone word of a button, words cut beside empty room, heads that do not meet.
import type { Page } from 'playwright-core'

export type Rule = 'cut' | 'over' | 'outside' | 'covered' | 'sideways' | 'breaks' | 'lone' | 'room' | 'heads'
export type Find = { rule: Rule; /** The thing by its class, the same wherever it stands. */ what: string; words: string; by: number; box: [number, number, number, number] }

export const misfits = (p: Page): Promise<Find[]> => p.evaluate(() => {
  const out: Find[] = [], wide = innerWidth, high = innerHeight
  const px = (v: string) => parseFloat(v) || 0
  const styles = new Map<Element, CSSStyleDeclaration>()
  const css = (el: Element) => styles.get(el) ?? (styles.set(el, getComputedStyle(el)), styles.get(el)!)
  const name = (el: Element) => { const own = [...el.classList].filter((c) => !/\d{3}/.test(c)).slice(0, 2).map((c) => `.${c}`).join(''); return own ? `${el.localName}${own}` : `${el.parentElement && el.parentElement !== document.body ? `${name1(el.parentElement)} > ` : ''}${el.localName}` }
  const name1 = (el: Element): string => { for (let up: Element | null = el; up && up !== document.body; up = up.parentElement) if (up.classList.length) return `.${up.classList[0]}`; return el.localName }
  const add = (rule: Rule, el: Element, by: number, r: DOMRect, more = '') => out.push({ rule, what: name(el) + more, words: ((el as HTMLElement).innerText || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 60), by: Math.round(by), box: [r.x, r.y, r.width, r.height].map(Math.round) as Find['box'] })
  const LAYER = '[role=dialog], [role=menu], [role=listbox], [role=tooltip], .sheet-layer, .sheet, .side-panel, .popout, .overlay, .settings-layer, .menu, .toast, .snackbar.over-layer, .drawer, .lightbox, .panel-page, .workspace-pop, .sidebar'
  const layer = (el: Element) => el.closest(LAYER)
  // Terminals, code and frames of others have their own ways.
  const OTHERS = 'svg, .visually-hidden, .xterm, pre, code, textarea, iframe, [aria-hidden=true] .bar, .katex, [inert], .skip-link, .sheet-way-out'
  const shown = (el: Element) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true })
  const scrolls = (el: Element, way: 'x' | 'y') => { const o = way === 'x' ? css(el).overflowX : css(el).overflowY; return (o === 'auto' || o === 'scroll') && (way === 'x' ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight) > 1 }
  // The boxes that cut what runs over their edge, from the inside out.
  const cutters = (el: Element) => {
    const all: Element[] = []
    let at = css(el).position
    for (let up = el.parentElement; up && up !== document.documentElement; up = up.parentElement) {
      if (at === 'fixed') break
      const s = css(up)
      if (at === 'absolute' && s.position === 'static' && s.transform === 'none' && s.contain === 'none') continue
      if (s.overflowX !== 'visible' || s.overflowY !== 'visible') all.push(up)
      at = s.position
    }
    return all
  }
  const inner = (el: Element) => { const r = el.getBoundingClientRect(); return new DOMRect(r.x + el.clientLeft, r.y + el.clientTop, el.clientWidth || r.width, el.clientHeight || r.height) }
  const meet = (a: DOMRect, b: DOMRect) => { const x = Math.max(a.left, b.left), y = Math.max(a.top, b.top); return new DOMRect(x, y, Math.max(0, Math.min(a.right, b.right) - x), Math.max(0, Math.min(a.bottom, b.bottom) - y)) }
  const seen = (r: DOMRect, el: Element, words = false) => [...(words && css(el).overflowX !== 'visible' ? [el] : []), ...cutters(el)].reduce((box, c) => meet(box, inner(c)), meet(r, new DOMRect(0, 0, wide, high)))
  const page = new DOMRect(0, 0, wide, high)

  // --- words: every line of them, as it is drawn
  type Line = { el: HTMLElement; r: DOMRect; box: DOMRect }
  const lines: Line[] = []
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement!
    if (!node.textContent!.trim() || el.closest(OTHERS) || !shown(el)) continue
    const range = document.createRange()
    range.selectNodeContents(node)
    for (const r of range.getClientRects()) if (r.width > 1 && r.height > 6 && r.right > 0 && r.left < wide && r.bottom > 0 && r.top < high) lines.push({ el, r, box: seen(r, el, true) })
  }
  // An inline box ends nothing in dots, whatever its sheet says.
  const dots = (el: Element, until: Element) => { for (let up: Element | null = el; up; up = up.parentElement) { const s = css(up); if ((s.textOverflow === 'ellipsis' && s.display !== 'inline') || (s as unknown as { webkitLineClamp: string }).webkitLineClamp !== 'none') return true; if (up === until) return false } return false }
  // Where words go on to a next line WebKit counts the space they broke at, which is drawn over no edge.
  const hangs = (el: Element) => !/Chrome|Firefox/.test(navigator.userAgent) && !css(el).whiteSpace.includes('nowrap') && css(el).textOverflow !== 'ellipsis'
  const fades = (el: Element) => css(el).maskImage !== 'none' || (css(el) as unknown as { webkitMaskImage?: string }).webkitMaskImage?.includes('gradient')
  for (const { el, r, box } of lines) {
    if (box.width < 2 || box.height < 2) continue
    for (const c of [...(css(el).overflowX === 'visible' ? [] : [el]), ...cutters(el)]) {
      const b = inner(c), s = css(c)
      if (fades(c)) break
      if (s.overflowX !== 'visible' && !scrolls(c, 'x') && r.right - b.right > (hangs(el) ? 5 : 2) && r.left < b.right - 2 && !dots(el, c)) { add('cut', el, r.right - b.right, r, ` in ${name1(c)}`); break }
      const low = r.height * 0.2
      if (s.overflowY !== 'visible' && !scrolls(c, 'y') && r.bottom - b.bottom > low + 1 && r.top < b.bottom - 3 && !dots(el, c)) { add('cut', el, r.bottom - b.bottom, r, ` low in ${name1(c)}`); break }
      if (scrolls(c, 'x') || scrolls(c, 'y')) break
    }
    // Over the window's edge with nothing that scrolls there.
    if (r.right > wide + 2 && r.left < wide - 2 && !cutters(el).length && !dots(el, document.body)) add('cut', el, r.right - wide, r, ' at the window')
  }

  // What stands in a field that he is not in.
  for (const el of document.querySelectorAll<HTMLInputElement>('input:not([type=checkbox], [type=radio], [type=range], [type=file], [type=hidden], [type=color])')) {
    if (el === document.activeElement || !el.value || !shown(el) || el.closest('.visually-hidden, [inert]') || css(el).textOverflow === 'ellipsis') continue
    if (el.scrollWidth - el.clientWidth > 2) add('cut', el, el.scrollWidth - el.clientWidth, el.getBoundingClientRect(), ' in its field')
  }

  // --- things over one another: words on words, words on a picture or an icon
  type Thing = { el: Element; r: DOMRect }
  const things: Thing[] = lines.filter((l) => l.box.width > 3 && l.box.height > 5).map((l) => ({ el: l.el, r: l.box }))
  // A ground drawn in a shape of its own (data-drawn-ground) is what its words stand on, and only its corners reach into the next one's box.
  for (const el of document.querySelectorAll('svg, img, input, select')) if (!el.parentElement?.closest('svg, .xterm') && !el.matches('svg[data-drawn-ground]') && shown(el) && !el.closest('.visually-hidden, [inert]')) { const r = seen(el.getBoundingClientRect(), el); if (r.width > 5 && r.height > 5) things.push({ el, r }) }
  things.sort((a, b) => a.r.top - b.r.top)
  const solid = (el: Element) => { const c = css(el).backgroundColor; return !(c === 'transparent' || /[,/] ?0?\.?\d*\)$/.test(c) && !/^rgb\(/.test(c) && !/, 1\)$/.test(c)) || css(el).backgroundImage !== 'none' }
  const drawn = (el: Element, x: number, y: number) => {
    // Something with a ground of its own lies over it there.
    for (const top of document.elementsFromPoint(x, y)) { if (top === el || el.contains(top)) return true; if (top.contains(el)) return true; if (solid(top) || /^(img|video|canvas|iframe)$/.test(top.localName)) return false }
    return true
  }
  for (let i = 0; i < things.length; i++) for (let j = i + 1; j < things.length && things[j]!.r.top < things[i]!.r.bottom - 4; j++) {
    const a = things[i]!, b = things[j]!
    if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el) || layer(a.el) !== layer(b.el)) continue
    const both = meet(a.r, b.r)
    // Two lines of one text stand as close as they like; an icon in a field or a badge on an icon is meant so.
    if (both.width <= 3 || both.height <= 5 || a.el.closest('.stage, .send-mark, .profile-dock, .badge, .avatar, [class*=badge]') || b.el.closest('.badge, .send-mark, .profile-dock, .avatar, [class*=badge]')) continue
    if ((/^(input|select)$/.test(a.el.localName) || /^(input|select)$/.test(b.el.localName)) && a.el.parentElement!.contains(b.el) ) continue
    // In the middle of a row that has the field's name too, its icon begins above it.
    if (a.el.localName === 'svg' && b.el.localName === 'input' && b.el.parentElement!.contains(a.el)) continue
    // The messages run out faded under the line above the box.
    if ([[a.el, b.el], [b.el, a.el]].some(([m, l]) => m!.closest('.messages') && l!.closest('.status-line'))) continue
    const [x, y] = [both.x + both.width / 2, both.y + both.height / 2]
    if (drawn(a.el, x, y) && drawn(b.el, x, y)) add('over', a.el, Math.min(both.width, both.height), both, ` and ${name(b.el)}`)
  }

  // --- controls: in the window, whole, and under nothing
  for (const el of document.querySelectorAll<HTMLElement>('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=switch], [role=menuitem], [role=option], [role=radio], [role=checkbox]')) {
    // The two that only the keyboard and a screen reader find.
    if (el.closest('.visually-hidden, [inert], .xterm, .skip-link, .sheet-way-out') || !shown(el)) continue
    const r = el.getBoundingClientRect()
    if (r.width < 6 || r.height < 6) continue
    const cuts = cutters(el), box = seen(r, el)
    const free = (way: 'x' | 'y') => cuts.some((c) => scrolls(c, way)) || (way === 'y' && css(el).position !== 'fixed' && scrolls(document.documentElement, 'y'))
    const partX = r.right > wide + 1.5 && r.left < wide - 1 || r.left < -1.5 && r.right > 1
    if (partX && !free('x')) { add('outside', el, Math.max(r.right - wide, -r.left), r); continue }
    const place = layer(el)?.getBoundingClientRect()
    if (!free('y') && (r.bottom > high + 1.5 || r.top < -1.5) && r.right > 0 && r.left < wide && (!place || meet(place, page).height > 40)) { add('outside', el, Math.max(r.bottom - high, -r.top), r, ' down'); continue }
    const turns = cuts.findIndex((c) => scrolls(c, 'x')), hide = (turns < 0 ? cuts : cuts.slice(0, turns)).find((c) => { const b = inner(c), s = css(c); return s.overflowX !== 'visible' && !scrolls(c, 'x') && (r.right - b.right > 3 && r.left < b.right - 3 || b.left - r.left > 3 && r.right > b.left + 3) })
    if (hide) { add('cut', el, r.right - inner(hide).right, r, ` a control in ${name1(hide)}`); continue }
    if (box.width < r.width * 0.6 || box.height < r.height * 0.6) continue
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2], hit = document.elementFromPoint(x, y)
    if (!hit || hit === el || el.contains(hit) || hit.contains(el) || layer(hit) !== layer(el) || css(el).pointerEvents === 'none' || el.closest('label')?.contains(hit) || (el.id && hit.closest('label')?.htmlFor === el.id)) continue
    // The same control once more, exactly on it: a press does the same (the "no connection" pill, once in the chat and once over all).
    const same = hit.closest(el.localName), on = same?.getBoundingClientRect()
    if (same && on && same.className === el.className && same.getAttribute('aria-label') === el.getAttribute('aria-label') && [on.left - r.left, on.top - r.top, on.right - r.right, on.bottom - r.bottom].every((d) => Math.abs(d) <= 1)) continue
    // The shade behind what is open.
    const shade = hit.getBoundingClientRect()
    if (shade.width >= wide * 0.9 && shade.height >= high * 0.6) continue
    // The card of "Show me" goes with what it points at, over all else.
    if (hit.closest('.walk-card')) continue
    // What stands still over a list that scrolls under it.
    const list = cuts.find((c) => scrolls(c, 'y'))
    if (list && !list.contains(hit)) continue
    for (var up: Element | null = hit, stuck = false; up && !up.contains(el); up = up.parentElement) if (css(up).position === 'sticky') stuck = true
    if (!stuck && !el.matches('input')) add('covered', el, 0, r, ` by ${name(hit)}`)
  }

  // --- a page that goes sideways; the tiles of what he adds and the first cards of Help do on purpose
  const doc = document.documentElement
  if (doc.scrollWidth > wide + 1) out.push({ rule: 'sideways', what: 'the page', words: '', by: doc.scrollWidth - wide, box: [0, 0, wide, high] })
  for (const el of document.querySelectorAll<HTMLElement>('body *')) {
    if (el.closest('svg, pre, code, table, textarea, .xterm, .visually-hidden, .upload-tiles, .help-cards') || !el.clientWidth) continue
    const s = css(el)
    // A strip that goes sideways on purpose is as low as its row.
    if (/auto|scroll/.test(s.overflowX) && /auto|scroll/.test(s.overflowY) && el.scrollWidth - el.clientWidth > 1 && el.clientHeight > 120 && shown(el)) add('sideways', el, el.scrollWidth - el.clientWidth, el.getBoundingClientRect())
  }

  // --- a button in two lines, a number alone on its line
  const rows = (el: Element) => {
    const all: Array<{ top: number; bottom: number; words: string[] }> = [], walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let node = walk.nextNode(); node; node = walk.nextNode()) for (const m of node.textContent!.matchAll(/\S+/g)) {
      const range = document.createRange()
      range.setStart(node, m.index); range.setEnd(node, m.index + m[0].length)
      const r = range.getClientRects()[0]
      if (!r || r.width < 1) continue
      const mid = (r.top + r.bottom) / 2, row = all.find((x) => mid > x.top && mid < x.bottom)
      if (row) row.words.push(m[0]); else all.push({ top: r.top, bottom: r.bottom, words: [m[0]] })
    }
    return all
  }
  for (const el of document.querySelectorAll<HTMLElement>('.button, .link-button, [role=tab], .segment, .badge, .chip, .tag')) {
    if (!shown(el) || el.closest('.visually-hidden, [inert]')) continue
    const r = el.getBoundingClientRect(), words = el.innerText.trim()
    if (!words || words.length > 40 || words.includes('\n') || r.right < 0 || r.left > wide || r.bottom < 0 || r.top > high) continue
    const n = rows(el).length
    if (n > 1) add('breaks', el, n, r)
  }
  for (const el of new Set(lines.map((l) => l.el))) {
    if (el.closest('.button, .markdown, .log-text, p, [contenteditable]') || el.childElementCount || el.textContent!.trim().length > 60) continue
    const all = rows(el)
    if (all.length > 1 && all.some((x) => x.words.length === 1 && /^[\d.,:%/()+-]*\d[\d.,:%/()+-]*$/.test(x.words[0]!))) add('lone', el, all.length, el.getBoundingClientRect())
  }

  // --- words cut with "…" beside empty room; not a column of names, one width in all its rows, nor what stands in the middle
  const MEANT = '.today-title, .titlebar-place > span'
  const cutWords = new Set<HTMLElement>()
  for (const { el } of lines) for (let up: HTMLElement | null = el; up && up !== document.body; up = up.parentElement) if (css(up).textOverflow === 'ellipsis' && css(up).overflowX !== 'visible') { if (up.scrollWidth - up.clientWidth > 1) cutWords.add(up); break }
  for (const el of cutWords) {
    const r = el.getBoundingClientRect()
    const part = seen(r, el)
    if (part.width < r.width - 2 || part.height < r.height - 2 || r.height > 60 || el.matches(MEANT)) continue
    // Something lies over its end: a thread drawn over its channel.
    const top = document.elementFromPoint(Math.min(r.right, wide) - 2, r.top + r.height / 2)
    if (top && !el.contains(top) && !top.contains(el)) continue
    let row: Element = el
    for (let up = el.parentElement; up && up.getBoundingClientRect().height <= Math.max(r.height * 2.6, 48) && !up.matches(LAYER); up = up.parentElement) row = up
    const box = row.getBoundingClientRect(), end = Math.min(box.right - px(css(row).paddingRight), wide)
    let next = end
    for (const t of things) if (!el.contains(t.el) && row.contains(t.el) && t.r.left >= r.right - 1 && t.r.top < r.bottom - 2 && t.r.bottom > r.top + 2) next = Math.min(next, t.r.left)
    for (const b of row.querySelectorAll('button, .button, .badge, .avatar, [role=switch]')) { const at = b.getBoundingClientRect(); if (shown(b) && !el.contains(b) && !b.contains(el) && at.width && at.left >= r.right - 1 && at.top < r.bottom - 2 && at.bottom > r.top + 2) next = Math.min(next, at.left) }
    const room = Math.min(next - r.right - 12, el.scrollWidth - el.clientWidth)
    if (row !== el && room >= 30) add('room', el, room, r)
  }

  // --- the columns' heads end on one line, and the message box of one line stands level with his panel
  if (matchMedia('(min-width: 768px)').matches) {
    const columns = [...document.querySelectorAll('.app > *')].filter((c) => shown(c) && !/fixed|absolute/.test(css(c).position) && c.getBoundingClientRect().width > 150)
    const heads = columns.flatMap((c) => {
      const box = c.getBoundingClientRect()
      const head = [...c.querySelectorAll('header, [class*=head], .side-title, .panel-title')].find((h) => { const r = h.getBoundingClientRect(); return shown(h) && r.top - box.top < 4 && r.width > box.width * 0.9 && r.height > 36 && r.height < 80 })
      return head ? [{ el: head, bottom: head.getBoundingClientRect().bottom }] : []
    })
    for (const h of heads.slice(1)) if (Math.abs(h.bottom - heads[0]!.bottom) > 0.6) add('heads', h.el, h.bottom - heads[0]!.bottom, h.el.getBoundingClientRect(), ` and ${name(heads[0]!.el)}`)
    const panel = document.querySelector('.sidebar .user-panel'), dock = document.querySelector('.app > .chat .footer')
    if (panel && dock && shown(panel) && shown(dock) && dock.children.length && dock.getBoundingClientRect().height < 76 && !document.querySelector('.sidebar .side-main > .voice-strip')) {
      const [a, b] = [panel.getBoundingClientRect(), dock.getBoundingClientRect()], off = Math.max(Math.abs(a.bottom - b.bottom), Math.abs(a.top - b.top))
      if (off > 0.6 && a.left >= 0 && a.right <= b.left + 1 && document.elementFromPoint(a.x + a.width / 2, a.y + a.height / 2)?.closest('.user-panel')) add('heads', dock, off, b, ' and .user-panel')
    }
  }
  return out
})
