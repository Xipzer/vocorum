// What he looks at in a list that scrolls stays where it is as things come and go above and below it: each thing he sees, read in
// every picture, and nothing of the list's own glides or comes up among them.
import type { Page } from 'playwright-core'

export type Held = { frames: number; /** By how many px it stood off its place at most, the outermost of them. */ moved: string[]; /** What went or came up in view. */ went: string[] }
type State = { seen: () => number; read: () => Held; stop: () => void }

/** From now on, until `held` asks. `list`: a box of the list, or in it. What scrolls it is found. `under`: the row under which something
 *  changes in view: only what stands above that has to stay. */
export const watchHeld = (p: Page, list: string, under = '') => p.evaluate(([list, under]) => {
  const w = window as unknown as { held?: State }
  w.held?.stop()
  let el = [...document.querySelectorAll<HTMLElement>(list)].filter((e) => e.getClientRects().length).at(-1)!
  while (el.parentElement && !(/auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1)) el = el.parentElement
  // A part with no words and no name of its own by the box it is in.
  const label = (e: Element): string => `${e.localName}${[...e.classList].slice(0, 2).map((c) => `.${c}`).join('')} "${(e.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 28)}"${e.textContent || e.classList.length || !e.parentElement ? '' : ` in ${label(e.parentElement)}`}`
  const view = () => { const r = el.getBoundingClientRect(); return { top: Math.max(r.top, 0), foot: Math.min(r.bottom, innerHeight) } }
  const ends = under ? el.querySelector(under)!.getBoundingClientRect().bottom : Infinity
  const inView = (r: DOMRect, v = view()) => r.width > 0 && r.height > 0 && r.bottom > v.top && r.top < v.foot
  // A box that begins above what he sees is told by what is in it, or by its foot: it may get longer up there.
  // What stands in a box as tall as the others make it (the picture beside a form) goes with that, and is no measure for the hold either.
  const all = [...el.querySelectorAll('*')], filled = all.filter((e) => /(^| )(size|strict)/.test(getComputedStyle(e).contain) && e.getBoundingClientRect().top < view().top - 1)
  // Nor is a mark that breathes for as long as something works.
  const breathes = document.getAnimations().filter((a) => a instanceof CSSAnimation && a.effect?.getComputedTiming().endTime === Infinity).map((a) => (a.effect as KeyframeEffect).target)
  const goesWith = (e: Element) => [...filled, ...breathes].some((box) => box?.contains(e))
  // What hangs out of a row that gives way, over the one above it (the count of linked sessions), goes with that row.
  const givesWay = (e: Element) => { for (let box = e.parentElement; under && box && box !== el; box = box.parentElement) if (box.getBoundingClientRect().top >= ends - 1) return true; return false }
  const seen = all.filter((e) => !goesWith(e) && !givesWay(e)).map((e) => [e, e.getBoundingClientRect()] as const).filter(([, r]) => inView(r)), holds = new Set<Element | null>(seen.map(([e]) => e.parentElement))
  const stood = new Map(seen.filter(([e, r]) => (r.top >= view().top - 1 ? r.top < ends - 1 : !holds.has(e) && r.bottom <= ends)).map(([e, r]) => [e, { edge: r.top >= view().top - 1 ? 'top' : 'bottom', at: 0 } as { edge: 'top' | 'bottom'; at: number }]))
  for (const [e, was] of stood) was.at = e.getBoundingClientRect()[was.edge]
  const most = new Map<Element, number>(), went = new Set<string>()
  let frames = 0, on = true
  const look = () => {
    if (!on) return
    frames++
    for (const [e, { edge, at }] of stood) {
      if (!e.isConnected) continue
      const by = e.getBoundingClientRect()[edge] - at
      if (Math.abs(by) > Math.abs(most.get(e) ?? 0)) most.set(e, by)
    }
    for (const a of document.getAnimations()) {
      const of = a.effect instanceof KeyframeEffect ? a.effect.target : null
      // (Room that is kept in it is a layer that stands still.)
      if (a.constructor !== Animation || a.id === 'room' || !of || !el.contains(of) || goesWith(of) || !inView(of.getBoundingClientRect()) || of.getBoundingClientRect().top >= ends - 1) continue
      const ways = (a.effect as KeyframeEffect).getKeyframes().map(({ offset: _o, computedOffset: _c, easing: _e, composite: _p, ...way }) => way)
      // A card that opens or closes up at a foot he sees moves nothing over that.
      const high = ways.map(({ height, marginBottom: _m, ...more }) => (Object.keys(more).length ? NaN : parseFloat(String(height)))), foot = of.getBoundingClientRect().top + Math.min(...high)
      if (!(foot <= view().foot)) went.add(`${label(of)} ${JSON.stringify(ways)}`)
    }
    next()
  }
  const next = () => { requestAnimationFrame(() => { const last = new ResizeObserver(() => { last.disconnect(); look() }); last.observe(document.documentElement) }) }
  next()
  w.held = {
    stop: () => { on = false },
    seen: () => frames,
    read: () => {
      on = false
      const off = [...most].filter(([, by]) => Math.abs(by) >= 1), all = new Map(off)
      return { frames, moved: off.filter(([e]) => !e.parentElement || !all.has(e.parentElement)).map(([e, by]) => `${Math.round(by)} px: ${label(e)}`), went: [...went] }
    },
  }
}, [list, under] as const)

export async function held(p: Page, ms = 700): Promise<Held> {
  await p.waitForTimeout(ms)
  // On a busy computer that is one or two pictures, which prove nothing.
  await p.waitForFunction(() => (window as unknown as { held: State }).held.seen() > 4, undefined, { timeout: 20_000 })
  return await p.evaluate(() => (window as unknown as { held: State }).held.read())
}

/** Scrolls what scrolls `list` to its middle or its end. How far it is then. */
export const scrollList = (p: Page, list: string, where: 'middle' | 'end' | 'top') => p.evaluate(async ([list, where]) => {
  let el = [...document.querySelectorAll<HTMLElement>(list!)].filter((e) => e.getClientRects().length).at(-1)!
  while (el.parentElement && !(/auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1)) el = el.parentElement
  const frame = () => new Promise(requestAnimationFrame), end = el.scrollHeight - el.clientHeight
  el.scrollTop = where === 'end' ? end : where === 'middle' ? Math.round(end / 2) : 0
  for (let i = 0; i < 4; i++) await frame()
  return el.scrollTop
}, [list, where] as const)

/** What is no list to be held: a chat (follow.ts), a field, and the stage of a talk, whose parts are as large as its view leaves them. */
const NOT = '.chat-history, .chat-history *, textarea, .talk-stage'
type Rows = { parts: (box: Element) => Element[]; ground: (box: Element) => Element; rowsIn: (box: Element | undefined, among: Element[]) => Element | undefined; tallest: (all: Element[]) => Element | undefined; beside: (row: Element, among: Element[]) => boolean }
/** In the page: where rows stand one under the other. */
const findsRows = () => {
  const parts = (box: Element) => [...box.children].filter((part) => part.getClientRects().length)
  const tallest = (all: Element[]) => all.sort((a, b) => b.clientHeight - a.clientHeight)[0]
  // What scrolls has its rows itself, or in the tallest of the parts that stand side by side in it (a page of Settings beside its ring to close it).
  const ground = (box: Element) => { const { display, flexDirection } = getComputedStyle(box); return (display === 'flex' && /^row/.test(flexDirection) && tallest(parts(box))) || box }
  // Boxes that stand beside each other: what changes in one moves what is under it there, and nothing in the others.
  const beside = (row: Element, among: Element[]) => { const r = row.getBoundingClientRect(); return among.some((other) => { const o = other.getBoundingClientRect(); return other !== row && o.top < r.bottom - 1 && o.bottom > r.top + 1 && !/absolute|fixed/.test(getComputedStyle(other).position) }) }
  // Each part of a frame has its place there (a card with a picture beside its form): no row comes in it but in one of its parts.
  const frame = (box: Element) => getComputedStyle(box).display === 'grid' && [...box.children].some((part) => getComputedStyle(part).gridRowStart !== 'auto')
  // It is no row itself, nor scrolled by itself, nor of a shape of its own, which what comes in it makes no longer (a face in a call).
  // (The picture of the first screens is as large as its name and the window leave it, and goes there by a rule of its own: first/moves.ts.)
  const holdsRows = (box: Element) => {
    const { display, flexDirection, overflowY, position, aspectRatio } = getComputedStyle(box)
    return box instanceof HTMLElement && aspectRatio === 'auto' && /^(block|flow-root|grid|flex)$/.test(display) && !(display === 'flex' && flexDirection.startsWith('row')) && !frame(box) && !/auto|scroll/.test(overflowY) && !/sticky|fixed|absolute/.test(position)
      && !box.matches('button, a, p, h1, h2, h3, h4, table, pre, iframe, label, [role=button], [role=option], [role=menuitem], .avatar, .first-top, :has(> input, > textarea, > label)')
  }
  const rowsIn = (box: Element | undefined, among: Element[]) => (!box ? undefined : frame(box) ? tallest(parts(box).filter(holdsRows)) : holdsRows(box) && !beside(box, among) ? box : undefined)
  Object.assign(window, { rows: { parts, ground, rowsIn, tallest, beside } satisfies Rows })
}
const STEPS = ['comes above', 'goes above', 'comes in view', 'goes in view', 'goes below'] as const

/** So much room is kept at the foot of `list` though he does not stand at its end: that holds nothing, and is an empty strip under its last row. */
const leftRoom = (p: Page, list: string) => p.evaluate((list) => {
  const el = document.querySelector<HTMLElement>(list)!, layers = el.getAnimations({ subtree: true }).filter((a) => a.id === 'room')
  const room = Math.max(0, ...layers.map((a) => parseFloat(String((a.effect as KeyframeEffect).getKeyframes()[0]!['paddingBottom'])) || 0))
  return room > 2 && el.scrollHeight - el.clientHeight - el.scrollTop > 2 ? Math.round(room) : 0
}, list)

/** Every box on top of the page that scrolls up and down: what of it moved, for each thing that came or went, and what empty room that left. */
export const heldBoxes = async (p: Page, wants: (box: string) => boolean = () => true, not = NOT) => {
  const boxes = await p.evaluate((not) => {
    document.querySelectorAll('[data-walked]').forEach((el) => el.removeAttribute('data-walked'))
    // At its foot, or in its middle where a bar lies over its foot (the emoji's kinds, a PDF's pages).
    const on = (el: Element) => { const r = el.getBoundingClientRect(), foot = Math.min(innerHeight, r.bottom); return [foot - Math.min(24, r.height / 3), (Math.max(0, r.top) + foot) / 2].some((y) => { const at = document.elementFromPoint(Math.min(innerWidth - 2, r.left + r.width / 2), y); return !!at && el.contains(at) }) }
    const scrolls = [...document.querySelectorAll<HTMLElement>('body *')].filter((el) => /auto|scroll/.test(getComputedStyle(el).overflowY) && el.clientHeight >= 120 && el.clientWidth >= 60)
    // Things side by side, none of which fills it, or that it goes sideways for and not down, are a strip (the files in the message box,
    // the cards in Help). (One whose rows are scrolled by a box in it is only the frame of that one.)
    const sideways = (el: Element) => el.scrollWidth > el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1
    const strip = (el: Element) => { const { display, flexDirection } = getComputedStyle(el), parts = [...el.children].filter((part) => part.getClientRects().length); return display === 'flex' && /^row/.test(flexDirection) && parts.length > 1 && (sideways(el) || parts.every((part) => part.clientWidth < el.clientWidth / 2)) }
    return scrolls.filter((el) => !el.matches(not) && !strip(el) && !el.querySelector('.chat-history') && !scrolls.some((other) => other !== el && el.contains(other) && other.clientHeight > 0.6 * el.clientHeight) && on(el))
      .map((el, i) => { el.dataset['walked'] = String(i); return `${[...(el.parentElement?.classList ?? [])].slice(0, 2).map((c) => `.${c}`).join('')} > ${el.localName}${[...el.classList].slice(0, 3).map((c) => `.${c}`).join('')}` })
  }, not)
  const out: Array<{ box: string; wrong: string[] }> = []
  await p.evaluate(findsRows)
  for (const [i, box] of boxes.entries()) {
    if (!wants(box)) continue
    const list = `[data-walked="${i}"]`, wrong: string[] = []
    // A log at its end shows the newest line, and is its page's there.
    const log = await p.locator(list).evaluate((el) => el.matches('[role="log"]'))
    for (const where of log ? ['middle'] as const : ['middle', 'end'] as const) for (const what of STEPS) {
      const there = await p.evaluate(async ([list, where, what]) => {
        const el = document.querySelector<HTMLElement>(list!), { parts, ground, rowsIn, beside } = (window as unknown as { rows: Rows }).rows, picture = () => new Promise(requestAnimationFrame)
        if (!el) return 'gone'
        // What came in view goes again from the same place.
        if (what === 'goes in view') return 'there'
        // The box of the rows: the last part, for as long as that is most of it.
        let into = ground(el)
        for (let last = parts(into).at(-1); last; last = parts(into).at(-1)) {
          const inner = rowsIn(last, [])
          if (!inner || (inner === last && !(last.children.length > 1 && last.clientHeight > 0.6 * into.clientHeight))) break
          into = inner
        }
        const made = (name: string, high: number) => Object.assign(document.createElement('div'), { className: name, style: `height: ${high}px; flex: none; grid-column: 1 / -1; box-sizing: border-box` })
        // Long enough on any screen.
        for (let n = 0; n < 60 && el.scrollHeight < el.clientHeight + 700; n++) into.append(Object.assign(made('held-more', 48), { textContent: `Row ${n}` }))
        if (what === 'goes below') into.append(made('held-came', 90))
        for (let n = 0; n < 3; n++) await picture()
        // A card they came in goes to its new height by and by.
        await Promise.allSettled(el.getAnimations({ subtree: true }).filter((a) => Number.isFinite(Number(a.effect?.getComputedTiming().endTime))).map((a) => a.finished))
        // What goes above stands where it came: wholly above what he sees.
        const end = el.scrollHeight - el.clientHeight, came = what === 'goes above' ? 90 : 0
        el.scrollTop = where === 'end' ? end : Math.round((end - came) / 2) + came
        for (let n = 0; n < 4; n++) await picture()
        if (el.scrollTop <= 120) return `scrolls by ${el.scrollTop}`
        if (what !== 'comes in view') return 'there'
        // Under the first whole row he sees, however deep that stands.
        const { top, bottom } = el.getBoundingClientRect(), foot = Math.min(bottom, innerHeight)
        const first = (box: Element): Element | undefined => {
          const among = parts(box)
          for (const row of among) {
            const r = row.getBoundingClientRect(), inner = r.bottom > top + 1 && r.top < foot && !/absolute|fixed|sticky/.test(getComputedStyle(row).position) ? rowsIn(row, among) : undefined
            const found = inner && first(inner)
            if (found) return found
            if (r.top >= top - 1 && r.height > 8 && r.bottom < foot - 60 && !/absolute|fixed|sticky/.test(getComputedStyle(row).position) && !beside(row, among)) return row
          }
        }
        document.querySelector('[data-held-row]')?.removeAttribute('data-held-row')
        const row = first(ground(el))
        row?.setAttribute('data-held-row', '')
        return row ? 'there' : 'none'
      }, [list, where, what] as const)
      // (No whole row stands over the foot of the view.)
      if (there === 'none') continue
      if (there !== 'there') { wrong.push(`not read: ${there}`); break }
      const inView = what.endsWith('in view')
      if (what === 'goes in view' && !await p.locator(`${list} .held-came`).count()) continue
      await p.waitForTimeout(260)
      await watchHeld(p, list, inView ? '[data-held-row]' : '')
      await p.evaluate(([list, where, what]) => {
        const el = document.querySelector<HTMLElement>(list!)!, { parts, ground, rowsIn } = (window as unknown as { rows: Rows }).rows
        // At the end more comes and goes above than his view is tall: the browser moves the list for that itself.
        const high = where === 'end' && what!.endsWith('above') ? el.clientHeight + 200 : 90, came = () => Object.assign(document.createElement('div'), { className: 'held-came', style: `height: ${high}px; flex: none; grid-column: 1 / -1` })
        if (what!.startsWith('goes')) return void el.querySelector('.held-came')?.remove()
        if (what === 'comes in view') return void el.querySelector('[data-held-row]')!.after(came())
        // Before the first row of the innermost box that began above what he sees.
        const view = el.getBoundingClientRect().top
        let into = ground(el), before = into.firstElementChild
        for (let box: Element | undefined = into; box;) {
          const rows: Element[] = parts(box), spans: Element | undefined = rows.find((row) => { const r = row.getBoundingClientRect(); return r.top < view - 1 && r.bottom > view + 1 })
          if (rows[0] && rows[0].getBoundingClientRect().bottom <= view) { into = box; before = rows[0] }
          box = rowsIn(spans, rows)
        }
        into.insertBefore(came(), before)
      }, [list, where, what] as const)
      const { moved, went } = await held(p, 380)
      if (moved.length || went.length) wrong.push(`${what}, at the ${where}: ${[...moved.slice(0, 3), ...went.slice(0, 2).map((one) => `goes: ${one}`)].join(' | ')}`)
      const left = await leftRoom(p, list)
      if (left) wrong.push(`${what}, at the ${where}: ${left} px of nothing are left under its last row`)
      // (What came above goes again in the next step, from the same place.)
    }
    await p.evaluate((list) => { document.querySelectorAll('.held-more, .held-came').forEach((el) => el.remove()); document.querySelector('[data-held-row]')?.removeAttribute('data-held-row'); const el = document.querySelector(list); if (el) el.scrollTop = 0 }, list)
    out.push({ box, wrong })
  }
  return out
}

type Went = { /** How far down each stood in every picture: what stands over it, and the foot of the box that grows round it, as far as it is seen. */ over: number[]; foot: number[]; /** At the end: how much of the view is over its first part, and under its last. */ room: { over: number; under: number }; /** How far the page went. */ by: number }
/** What a press makes in a page that scrolls, in every picture from now on, until `madeWhole` asks. `first`, `last`: its first and its last part,
 *  once it is there. `over`: something that stands over it all the while. `grows`: the box that gets taller for it. */
export const watchMade = (p: Page, { first, last, over, grows = '' }: { first: string; last: string; over: string; grows?: string }) => p.evaluate(({ first, last, over, grows }) => {
  const w = window as unknown as { made?: { seen: () => number; read: () => Went } }, find = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((e) => e.getClientRects().length).at(-1)
  const mark = find(over)!
  let view: HTMLElement = mark
  while (view.parentElement && !/auto|scroll/.test(getComputedStyle(view).overflowY)) view = view.parentElement
  // Slowly, all that moves alike: a busy computer draws what lies between, too.
  const { animate } = Element.prototype, { play } = Animation.prototype, slow = (it: Animation) => { it.playbackRate = 0.25; return it }
  Element.prototype.animate = function (...of) { return slow(animate.apply(this, of)) }
  Animation.prototype.play = function () { play.call(slow(this)) }
  const from = view.scrollTop, went = { over: [] as number[], foot: [] as number[] }, at = (y: number) => Math.round((y - view.getBoundingClientRect().top) * 10) / 10
  let on = true, seen = 0
  const look = () => {
    if (!on) return
    if (find(last)) seen++
    went.over.push(at(mark.getBoundingClientRect().top))
    if (grows) went.foot.push(Math.min(view.clientHeight, at(find(grows)!.getBoundingClientRect().bottom)))
    next()
  }
  const next = () => { requestAnimationFrame(() => { const end = new ResizeObserver(() => { end.disconnect(); look() }); end.observe(document.documentElement) }) }
  next()
  w.made = {
    seen: () => seen,
    read: () => { on = false; return { ...went, room: { over: at(find(first)!.getBoundingClientRect().top), under: Math.round((view.clientHeight - at(find(last)!.getBoundingClientRect().bottom)) * 10) / 10 }, by: Math.round(view.scrollTop - from) } },
  }
}, { first, last, over, grows })
export async function madeWhole(p: Page, ms = 1500): Promise<Went> {
  await p.waitForFunction(() => (window as unknown as { made: { seen: () => number } }).made.seen() > 0)
  await p.waitForTimeout(ms)
  await p.waitForFunction(() => (window as unknown as { made: { seen: () => number } }).made.seen() > 6, undefined, { timeout: 20_000 })
  return await p.evaluate(() => (window as unknown as { made: { read: () => Went } }).made.read())
}
/** So far one of these went back at most, on its way from the first place to the last. */
export const wayBack = (at: number[]) => {
  if (!at.length) return 0
  const on = Math.sign(at.at(-1)! - at[0]!) || 1
  let far = -Infinity, back = 0
  for (const y of at) { far = Math.max(far, y * on); back = Math.max(back, far - y * on) }
  return Math.round(back * 10) / 10
}
