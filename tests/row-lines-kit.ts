// What stands askew in a row or a list, measured in the page (every-surface.browser.test.ts, menus-still.browser.test.ts).
import type { Page } from 'playwright-core'

export type Askew = { /** Which rule. */ rule: 'middle' | 'field' | 'end' | 'height' | 'heading'; what: string; off: number; box: { x: number; y: number; width: number; height: number } }

/** Read in other ways, or not at all. */
export const BARS = [
  '.chat-header, .panel-head, .panel-tabs, .user-panel, .voice-strip, .shell-mark, .access-line, .locked-banner, .archived-bar, .selection-controls, .offline-pill', // a bar along an edge, as high as its controls
  '.select-trigger, .search-filter-field, .wsl-item', // a field, and a row round a large picture
  '.settings-picture', // a picture he can change: its pencil lies on its edge
  '.file-row, .text-file-foot, .message .section, .run-row, .channel-page-id', // a card round a large sign, and one whose tools are for all of it
  '.tl-lane', // a drawing of a day: a mark is at its hour
  '.welcome-connect', // grows at its foot while an agent connects: its arrow stays beside its picture
  '.updates-page > .settings-group:first-child > .settings-item:first-child', // its button never moves while an update says more (updates-page.browser.test.ts)
  '.composer, .vcard, .lightbox-foot', // the message box and what stands in its frame
].join()
/** Cards of several lines: what acts on one stands at its upper right corner, in line with its first words, and all that is
 *  under them has the whole width (hold-row.css, `card`). Everywhere else it stands in the middle of its row. */
export const CARDS = [
  '[data-card], .job-row, .today-row, .need-card, .inbox-by',
  '.category, .run-head', // the heading of a list, and what is under it
  '.help-row', // a title that is pressed, in columns beside others
].join()
/** Words that the app says itself and that are never long: only names and what people write are. */
export const SAID = '.settings-phone-row, .sheet-item:not(.two-line), .approval-head, .secret-ask-head, .secret-machine, .category-name, .model-badge, .send-waiting, .reply-bar, .self-group, .forward-item, .settings-select'

/** Of all that is drawn inside `scope`:
 *  middle: a switch, a button or a tick beside the words of a row, that is not in the middle of them, however many lines they
 *    are; a sign with nothing to press may stand on one of the lines too, and so does what acts on a card;
 *  field: a button beside a field, that is not on the middle of it (of the first line, where it has several);
 *  end: rows of one list whose last thing ends at an edge that is theirs all but for a few pixels;
 *  height: buttons side by side of different heights;
 *  heading: a first row nearer to its heading than the others on the page to theirs, or further away. */
export const askew = (p: Page, scope: string, apart = BARS): Promise<Askew[]> => p.evaluate(({ scope, apart, cards }) => {
  const out: Askew[] = []
  const shown = (el: Element) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true })
  const name = (el: Element) => `${el.localName}${[...el.classList].slice(0, 2).map((c) => `.${c}`).join('')}`
  const words = (el: Element) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 28)
  const add = (rule: Askew['rule'], el: Element, what: string, off: number) => { const { x, y, width, height } = el.getBoundingClientRect(); out.push({ rule, what, off: Math.round(off * 10) / 10, box: { x, y, width, height } }) }
  // Where nothing hides it: a line of words may be cut to a few pixels by what holds it.
  type Line = { left: number; right: number; top: number; bottom: number; mid: number; node: Element }
  const linesOf = (el: Element, not?: Element) => {
    const all: Line[] = [], walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    while (walk.nextNode()) {
      const node = walk.currentNode, on = node.parentElement!
      if (!node.textContent!.trim() || not?.contains(on) || !shown(on) || on.closest('.visually-hidden, svg')) continue
      // Lines of long words that what holds them cuts off are not there to see.
      let from = -Infinity, to = Infinity, start = -Infinity, end = Infinity
      for (let box: Element | null = on; box && box !== el.parentElement; box = box.parentElement) if (getComputedStyle(box).overflowY !== 'visible') { const b = box.getBoundingClientRect(); from = Math.max(from, b.top); to = Math.min(to, b.bottom) }
      // Words that are cut end where they are cut.
      for (let box: Element | null = on; box && box !== el.parentElement; box = box.parentElement) if (getComputedStyle(box).overflowX !== 'visible') { const b = box.getBoundingClientRect(); start = Math.max(start, b.left); end = Math.min(end, b.right) }
      const range = document.createRange()
      range.selectNodeContents(node)
      for (const r of range.getClientRects()) if (r.width > 1 && r.height > 4 && r.top + r.height / 2 > from && r.top + r.height / 2 < to) all.push({ left: Math.max(r.left, start), right: Math.min(r.right, end), top: r.top, bottom: r.bottom, mid: r.top + r.height / 2, node: on })
    }
    return all
  }
  // Computers by their small pictures stand where words would, and so do the bars under the words of a measure or a login.
  const facesOf = (el: Element): Line[] => [...el.querySelectorAll('.db-faces, .db-meter > .measure-bar, .of-limits > .usage-bar')].filter(shown).map((node) => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, mid: r.top + r.height / 2, node } })
  const roots = [...document.querySelectorAll(scope)].filter((el) => shown(el) && el.getBoundingClientRect().width > 0)
  const top = roots.filter((el) => !roots.some((other) => other !== el && other.contains(el)))
  const SIGNS = 'svg, [role=switch], input[type=checkbox], input[type=radio], button, .button, .icon-button, select'
  // A count ends where the pill it stands in ends.
  const COUNTS = '.badge, .count-badge'
  for (const root of top) {
    // --- a sign beside the words of its row
    for (const sign of root.querySelectorAll<HTMLElement>(SIGNS)) {
      const b = sign.getBoundingClientRect()
      if (!b.width || !b.height || b.height > 44 || !shown(sign) || sign.closest(`${apart}, .visually-hidden`)) continue
      // Alone on a ground of its own, the size of several lines, it is a picture.
      let ground: Element = sign
      while (ground.parentElement !== root && ground.parentElement!.childElementCount === 1 && !linesOf(ground.parentElement!).length) ground = ground.parentElement!
      if (sign.localName === 'svg' && ground.getBoundingClientRect().height >= 32 && !ground.matches('button, a')) continue
      // What is only an icon is read as its icon, a button with words as the button, a sign in one with the button.
      const around = sign.parentElement!.closest('button, .button, .icon-button, [role=button]')
      if (around && root.contains(around) && around.getBoundingClientRect().height <= 44) continue
      const own = linesOf(sign)
      if (sign.localName === 'button' && b.height <= 26 && own.length) continue
      if (own.length > 1 && new Set(own.map((l) => Math.round(l.mid / 4))).size > 1) continue
      const mark = !own.length ? sign.querySelector('svg')?.getBoundingClientRect() ?? b : b, mid = mark.top + mark.height / 2
      if (mark.width > 30 && !own.length && !sign.matches('[role=switch], select')) continue
      // Its row: the nearest thing that has words beside it, not only over or under it.
      let row = sign.parentElement!, beside: Line[] = []
      for (; row !== root.parentElement; row = row.parentElement!) {
        if (row.getBoundingClientRect().height > 220) { beside = []; break }
        const all = [...linesOf(row, sign), ...facesOf(row)]
        beside = all.filter((l) => (l.right <= b.left + 2 || l.left >= b.right - 2) && !l.node.closest('.button, .icon-button'))
        if (beside.some((l) => l.top < b.bottom && l.bottom > b.top)) break
        beside = []
      }
      if (!beside.length) continue
      const middle = Math.abs((Math.min(...beside.map((l) => l.top)) + Math.max(...beside.map((l) => l.bottom))) / 2 - mid)
      const off = sign.matches('svg') || sign.closest(cards) ? Math.min(middle, ...beside.map((l) => Math.abs(l.mid - mid))) : middle
      if (off > 2.5) add('middle', sign, `${name(row)} > ${name(sign)} "${words(sign) || words(row)}"`, off)
    }
    // --- buttons side by side
    const buttons = [...root.querySelectorAll<HTMLElement>('.button, .icon-button, select')].filter((el) => !el.closest(apart) && shown(el) && el.offsetHeight > 0)
    const seen = new Set<string>()
    for (const one of buttons) for (const other of buttons) {
      if (one === other || one.parentElement !== other.parentElement || one.contains(other) || other.contains(one)) continue
      const a = one.getBoundingClientRect(), b = other.getBoundingClientRect()
      if (a.right > b.left + 1 || b.left - a.right > 40 || Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) < Math.min(a.height, b.height) / 2 || Math.abs(a.height - b.height) < 1) continue
      const what = `${name(one)} ${a.height} beside ${name(other)} ${b.height} "${words(one)}" "${words(other)}"`
      if (!seen.has(what)) { seen.add(what); add('height', one, what, Math.abs(a.height - b.height)) }
    }
    // --- a button beside a field
    for (const field of root.querySelectorAll<HTMLElement>('input:not([type=checkbox], [type=radio], [type=file], [type=range], [type=hidden]), textarea, select')) {
      if (!shown(field) || field.closest(apart)) continue
      const f = field.getBoundingClientRect(), style = getComputedStyle(field)
      const mid = field.localName === 'textarea' ? f.top + parseFloat(style.paddingTop) + parseFloat(style.borderTopWidth) + parseFloat(style.lineHeight) / 2 : f.top + f.height / 2
      for (const button of field.parentElement!.querySelectorAll<HTMLElement>(':scope > button, :scope > .button')) {
        const b = button.getBoundingClientRect(), off = Math.abs(b.top + b.height / 2 - mid)
        if (f.height && b.height && shown(button) && b.top < f.bottom && b.bottom > f.top && off > 1.5) add('field', button, `${name(field.parentElement!)}: ${name(button)} "${words(button)}" beside ${name(field)}`, off)
      }
    }
    // --- where the rows of a list end
    for (const list of [root, ...root.querySelectorAll('*')]) {
      const box = list.getBoundingClientRect()
      if (list.childElementCount < 2 || box.width < 200 || !shown(list) || getComputedStyle(list).display === 'inline') continue
      const kinds = new Map<string, Element[]>()
      for (const child of list.children) { if (child.closest(`${apart}, .message`)) continue; const r = child.getBoundingClientRect(); if (r.width > box.width * 0.8 && r.height > 20 && r.height < 160 && shown(child)) { const k = child.classList[0] ?? child.localName; kinds.set(k, [...(kinds.get(k) ?? []), child]) } }
      for (const [, rows] of kinds) {
        if (rows.length < 2) continue
        const ends = rows.flatMap((row) => {
          const at = [...row.querySelectorAll<HTMLElement>(`${SIGNS}, ${COUNTS}`)].filter((el) => shown(el) && el.getBoundingClientRect().width).map((el) => {
            const bare = !el.matches('svg') && !el.matches(`.button, [role=switch], select, input, ${COUNTS}`) ? el.querySelector('svg') ?? null : el
            return bare ? { el, right: bare.getBoundingClientRect().right } : null
          }).filter((x) => x !== null)
          // Words that are cut end with the dots that say so, at the end of what holds them.
          for (const l of linesOf(row)) at.push({ el: l.node as HTMLElement, right: l.node.scrollWidth > l.node.clientWidth && getComputedStyle(l.node).textOverflow === 'ellipsis' ? l.node.getBoundingClientRect().right : l.right })
          const last = at.reduce<{ el: HTMLElement; right: number } | null>((m, x) => (!m || x.right > m.right ? x : m), null)
          // Buttons that wrap end where they end.
          if (new Set([...row.children].filter((c) => c.matches('.button')).map((c) => c.getBoundingClientRect().top)).size > 1) return []
          return last && row.getBoundingClientRect().right - last.right < 60 ? [{ row, ...last }] : []
        })
        // Words that wrap end where they end: only what is set at the end counts.
        const set = ends.filter((e) => e.el.matches(SIGNS) || (e.el.getBoundingClientRect().width < 140 && linesOf(e.el).length === 1))
        if (set.length < 2) continue
        const far = Math.max(...set.map((e) => e.right))
        const off = set.filter((e) => far - e.right > 1 && far - e.right < 16)
        for (const e of off.slice(0, 2)) add('end', e.el, `${name(list)} > ${name(e.row)}: ${name(e.el)} "${words(e.el) || words(e.row)}" ends early`, far - e.right)
      }
    }
    // --- the first row under a heading
    const gaps: { el: Element; gap: number; level: string }[] = []
    for (const h of root.querySelectorAll('h2, h3, h4, [role=heading], .settings-heading, .settings-subhead')) {
      if (!shown(h) || h.closest('[role=dialog] header')) continue
      const box = h.getBoundingClientRect(), text = linesOf(h).at(-1)
      if (!text || !box.width) continue
      let next: Element | null = h
      const drawn = (el: Element | null) => el && shown(el) && el.getBoundingClientRect().height > 2
      while (next && next !== root && !next.nextElementSibling) next = next.parentElement
      next = next === root ? null : next?.nextElementSibling ?? null
      while (next && !drawn(next)) next = next.nextElementSibling
      if (!next) continue
      const first = next.getBoundingClientRect()
      if (first.top < box.bottom - 1 || first.top - text.bottom > 60) continue
      gaps.push({ el: h, gap: first.top - text.bottom, level: `${h.localName}.${h.classList[0] ?? ''} over ${next.classList[0] ?? next.localName}` })
    }
    for (const level of new Set(gaps.map((g) => g.level))) {
      const same = gaps.filter((g) => g.level === level), most = [...same].sort((a, b) => a.gap - b.gap)[Math.floor(same.length / 2)]!
      for (const g of same) if (Math.abs(g.gap - most.gap) > 1.5) add('heading', g.el, `${level} "${words(g.el)}" ${g.gap.toFixed(1)}, the others ${most.gap.toFixed(1)}`, g.gap - most.gap)
    }
  }
  return out
}, { scope, apart, cards: CARDS })

/** Names and notes of rows are as long as they may get: words are put after what stands there, for as long as `run` takes. */
export async function grown<T>(p: Page, scope: string, run: () => Promise<T>): Promise<T> {
  const TAIL = ' and all of the harbour with its lamps, posts and the long winter timetable'
  await p.evaluate(({ scope, tail }) => {
    const made: Array<[Text, string]> = []
    for (const root of document.querySelectorAll(scope)) {
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      while (walk.nextNode()) {
        const node = walk.currentNode as Text, on = node.parentElement!
        if (!/\p{L}{3}/u.test(node.data) || made.some(([n]) => n === node) || on.closest('button:not([class*=row], [class*=item], [class*=card]), .button, .icon-button, time, [role=tab], [role=switch], select, option, h1, h2, h3, h4, .badge, .db-meter-label, svg, code, pre, .visually-hidden, [class*=title], [class*=time], [class*=count], [class*=state], [class*=status]')) continue
        made.push([node, node.data])
        node.data += tail
      }
    }
    Object.assign(window, { grownWords: made })
  }, { scope, tail: TAIL })
  await p.waitForTimeout(120)
  try { return await run() } finally {
    await p.evaluate(() => { for (const [node, was] of (window as unknown as { grownWords: Array<[Text, string]> }).grownWords) node.data = was })
  }
}
