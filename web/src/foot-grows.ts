// What comes into the foot of a chat (the offer to save a secret, a notice, the reply bar, files) or goes from it moves the
// chat by its height. The box and the chat's list have their new heights at once; what he sees then goes from where it stood to
// where it stands (parts-go.ts), over the time a new message glides in: the box's top edge, what comes in under that, all that
// stands over it, and the chat in step with it. The same when one thing there turns into another (an offer into its form), in its
// place or in the place of another: from height to height. One place for all of them; what is new in the foot has it too.
import { asSeen, begin, goesOn, reducedMotion, stillToGo, type Pace } from './motion.ts'
import { drawnAt, groundOf, paintOf, parted, sendOff, whole, type Move } from './parts-go.ts'
import { TAP_GLIDE } from './text.ts'

/** What he calls up himself is there almost at once; he can type from its first frame on. */
const OWN = '.reply-bar, .upload-row, .upload-tiles, .slash-command', OWN_MS = 150
/** The box itself, what opens over the chat and takes no room, and what has a movement of its own. */
const APART = '.composer, .palette, .attach-sheet, .selection-dock, .status-line, .notice-slot, .moving-ground'
/** The strip of files has nothing behind it. It stands there at once, with the line that fades the chat out over it, and the chat makes
 *  room under those: no word of it is seen at the pictures. */
const BARE = '.upload-row', LINE = '.status-line'

/** How far its edges are over the line he writes on. `flows`: it takes room there. `boxed`: in the box, not over it. */
type Place = { top: number; foot: number; flows: boolean; boxed: boolean }
/** Where all of it stands, so measured. `edge`: where the foot begins and the chat ends; `under`: how far it goes below that line.
 *  `card`: what is drawn as the box. `tops`: how high that is, and the `bar` it is in. `floor`: where what he writes begins. */
type Stands = { edge: number; under: number; bar: HTMLElement; card: HTMLElement; tops: Map<Element, number>; floor: number; things: Map<HTMLElement, Place> }
/** What is on its way, and how far off each set out. `by`: the chat, `edge`: where he sees it end. */
type Going = { by: number; edge: number; tops: Map<Element, number>; moves: Move[]; fades: HTMLElement[]; runs: Animation[]; ends: () => void }

/** Where a thing over the message box stands, also while it is still drawn on its way there. */
export function placeInFoot(el: Element) {
  const box = el.getBoundingClientRect(), thing = el.closest('.footer > *')
  return new DOMRect(box.x, box.y - (thing ? drawnAt(thing) : 0), box.width, box.height)
}

/** On a phone the box, and what stands over it, is drawn on the chat's own ground, with nothing between. Where the line that ends the
 *  rows is on its way over them, from `by` off its place, `ends` px down `bar`, that ground goes with it, over the rows it comes to or
 *  leaves, and as it is there: a wallpaper stands still. */
function chatUnder(chat: HTMLElement, bar: HTMLElement, ends: number, by: number) {
  // (From a little over it on: what stands where is known in whole pixels.)
  const frame = document.createElement('i'), ground = document.createElement('i'), at = ends - 2, all = chat.getBoundingClientRect(), own = bar.getBoundingClientRect()
  frame.className = 'moving-ground'
  Object.assign(frame.style, { inset: `${at}px 0 auto`, height: `${Math.abs(by) + 2}px` })
  Object.assign(ground.style, { ...paintOf(chat), top: `${all.y - own.y - at}px`, left: `${all.x - own.x}px`, width: `${all.width}px`, height: `${all.height}px` })
  frame.append(ground)
  return { frame, ground }
}

function measure(foot: HTMLElement): Stands | undefined {
  const bar = foot.querySelector<HTMLElement>(':scope > :is(.footer, .archived-bar, .output-bar)')
  if (!bar?.getClientRects().length) return undefined
  const box = bar.querySelector<HTMLElement>(':scope > .composer-box'), card = box?.getClientRects().length ? box : bar
  const y = (el: HTMLElement) => { let sum = 0; for (let e: HTMLElement | null = el; e && e !== bar; e = e.offsetParent as HTMLElement | null) sum += e.offsetTop; return sum }
  // The box grows with his words at once, as he types: all is measured from where they begin.
  const writes = [...box?.querySelectorAll<HTMLElement>(':scope > .composer') ?? []].find((el) => el.offsetHeight)
  const line = writes ? y(writes) + parseFloat(getComputedStyle(writes).paddingTop) : bar.clientHeight, things = new Map<HTMLElement, Place>()
  if (box) for (const el of [...bar.children, ...box.children].filter((el) => el !== box && !el.matches('.composer, .attach-sheet, .moving-ground')).flatMap(whole)) {
    if (!(el instanceof HTMLElement) || !el.offsetParent) continue
    // The line over the box fades the chat out under it, also with nothing in it.
    const top = line - y(el), flows = !/absolute|fixed/.test(getComputedStyle(el).position)
    if (el.offsetHeight > 1 || !flows || el.matches('.going')) things.set(el, { top, foot: top - el.offsetHeight, flows, boxed: card === box && box.contains(el) })
  }
  const edge = line + bar.getBoundingClientRect().top + bar.clientTop - foot.getBoundingClientRect().top
  return {
    edge, under: foot.offsetHeight - edge, bar, card, tops: new Map([[bar, line + bar.clientTop], ...(card === box ? [[box, line - y(box)] as const] : [])]),
    floor: writes ? line - y(writes) : 0, things,
  }
}
/** The same, with that line `by` px lower. */
const lowered = (was: Stands, by: number): Stands => by ? {
  ...was, edge: was.edge + by, tops: new Map([...was.tops].map(([el, top]) => [el, top + by])), floor: was.floor + by,
  things: new Map([...was.things].map(([el, at]) => [el, { ...at, top: at.top + by, foot: at.foot + by }])),
} : was
const same = (a: Stands, b: Stands) => a.edge === b.edge && a.things.size === b.things.size &&
  [...a.things].every(([el, { top, foot }]) => { const at = b.things.get(el); return at?.top === top && at.foot === foot })

/** `glides`: whether he is at the chat's end, or reads further up, and looks on. Else all of it is there, or gone, at once. */
export function footGrows(foot: HTMLElement, glides: () => boolean, list: {
  /** The foot has gone up by `by`. Also by nothing: with one thing gone for another the chat may have been measured without
   *  either, and is a little short of its end then. The list takes its place in the room it has now and goes there over `pace`, or
   *  over what it says. `edge`: how far below its place the foot is still seen to begin. */
  placed: (by: number, edge: number, pace: Pace) => Pace
  /** His finger is on the foot, and all that is on its way with it waits. */
  held: (down: boolean) => void
  /** All of it is there. */
  there: () => void
}): () => void {
  // As last laid out: all of it, and how tall it was.
  // First noted with the picture that shows it, where nothing has to be laid out for it.
  let stood: Stands | undefined, high = 0
  const note = () => { stood = measure(foot); high = foot.offsetHeight }
  const sizes = new ResizeObserver(note)
  sizes.observe(foot)
  const dock = () => foot.querySelector<HTMLElement>(':scope > .jump-dock.bottom')

  let going: Going | undefined
  const stop = () => {
    const was = going
    going = undefined
    was?.runs.forEach((run) => run.cancel())
    was?.ends()
  }
  /** `came`: what is new there. `said`: what has words now that he must read at once: it stands there whole while the chat makes room. */
  const goes = (own: boolean, came: HTMLElement[] = [], said: HTMLElement[] = []) => {
    const now = measure(foot), less = stood && now ? now.under - stood.under : 0
    // In a box as tall as it may be what comes takes its room from his words, and gives it back: its edge stands still.
    const was = stood && now && less * (now.edge - stood.edge) < 0 ? lowered(stood, -less) : stood
    note()
    if (!was || !now || same(was, now)) return
    // On its way already: from where it is now, all of it by one clock (motion.ts).
    const before = going, run = before?.runs.find((one) => one.effect), { left, now: since } = run ? stillToGo(run) : { left: 0, now: null }, by = now.edge - was.edge
    const rest = (el?: Element) => { const m = before?.moves.find((m) => m.el === el); return { top: m ? m.by * left : 0, foot: m ? (m.by - m.opens) * left : 0 } }
    const ms = own ? OWN_MS : TAP_GLIDE.ms
    const pace: Pace = (run && goesOn(run, before!.by, by, ms)) ?? { duration: ms, easing: left ? 'ease-out' : 'ease-in-out', began: left ? since : null }
    const fades = new Map((before?.fades ?? []).filter((el) => el.isConnected).map((el) => [el, asSeen(el, ({ opacity }) => Number(opacity))]))
    const tops = new Map([...now.tops].filter(([el]) => was.tops.has(el)).map(([el, top]) => [el, top - was.tops.get(el)! + (before?.tops.get(el) ?? 0) * left]))
    stop()

    const moves: Move[] = [], things = [...now.things]
    /** Its top is so far off, and its foot: where these differ it is cut at its foot, and what is in it goes with its top. */
    const goesBy = (el: Element, top: number, foot = top, stays = false) => {
      if (Math.abs(top - foot) >= 1 && parted(el)) moves.push({ el, by: top, opens: top - foot, stays })
      else if (Math.abs(foot) >= 0.5) moves.push({ el, by: foot, opens: 0 })
    }
    const gone = [...was.things].filter(([el, { flows }]) => flows && (!now.things.has(el) || el.matches('.going')))
    /** What is new there comes out over what stood under it, or in the place of what stood there (not `alone`), both where he sees them:
     *  so far off are its top and its foot then. */
    const comes = (i: number) => {
      const [, at] = things[i]!, inside = at.boxed || now.card !== was.card || now.tops.size === 1
      const beside = ([el, { flows, boxed }]: [HTMLElement, Place]) => flows && boxed === at.boxed && was.things.has(el), under = things.slice(i + 1).find(beside), over = things.slice(0, i).findLast(beside)
      const from = under ? was.things.get(under[0])!.top : inside ? was.floor : was.tops.get(now.card)!, to = over ? was.things.get(over[0])!.foot : Infinity
      const there = gone.filter(([, { top, foot, boxed }]) => boxed === at.boxed && foot >= from - 1 && top <= to + 1).map(([el, { top, foot }]) => ({ top: top - rest(el).top, foot: foot - rest(el).foot }))
      const alone = !there.length, seen = from - (under ? rest(under[0]).top : inside ? 0 : (before?.tops.get(now.card) ?? 0) * left)
      if (alone) there.push({ top: seen, foot: seen })
      return { top: at.top - Math.max(...there.map(({ top }) => top)), foot: at.foot - Math.min(...there.map(({ foot }) => foot)), alone }
    }
    const none = (at?: Place) => !at || at.top === at.foot
    const strip = things.findIndex(([el, at]) => el.matches(BARE) && !none(at) && none(was.things.get(el))), bare = strip < 0 ? undefined : comes(strip).foot
    const edge = bare ?? by + (before?.edge ?? 0) * left
    if (bare !== undefined) tops.set(now.bar, bare)
    // Where the rows end for him: so far off, and so far down the bar.
    let cut = 0, cutAt = 0
    for (const [i, [el, at]] of things.entries()) {
      const had = was.things.get(el), { top, foot } = rest(el), low = had ? at.foot - had.foot + foot : 0
      // It hangs over the box, and goes with that, or is there at once over the files that come in.
      if (!at.flows) {
        const off = had ? bare ?? low : tops.get(el.offsetParent!) ?? 0, line = el.matches(LINE)
        if (line) { cut = off; cutAt = now.tops.get(now.bar)! - at.foot }
        // The words in that line go with the chat all the same, and come out from under its foot.
        goesBy(el, had && line ? low - foot + top : off, off, line)
        continue
      }
      if (had) {
        goesBy(el, el.matches(`${BARE}, .going`) || said.some((bar) => bar.contains(el)) ? low : at.top - had.top + top, low)
        continue
      }
      const from = comes(i)
      goesBy(el, el.matches(BARE) || (!from.alone && el.matches('[role=alert], [role=status]')) ? from.foot : from.top, from.foot)
      if (!el.matches(BARE) && from.alone && came.some((bar) => bar.contains(el))) fades.set(el, 0)
    }
    const over = dock()
    if (over?.childElementCount) goesBy(over, by + rest(over).top)
    const clock = { ...list.placed(by, edge, pace), fill: 'backwards' as const }, ground = tops.get(now.card) ?? 0, drawn = Math.abs(ground) >= 1 ? groundOf(now.card, ground) : undefined
    const under = now.card !== now.bar && Math.abs(cut) >= 1 ? chatUnder(foot.parentElement!, now.bar, cutAt, cut) : undefined
    // (All of it goes by the first, also where the chat alone is on its way.)
    const sent = sendOff(moves, clock), runs = [foot.animate(null, clock), ...(sent?.runs ?? [])], down = (by: number) => [{ transform: `translateY(${by}px)` }, { transform: 'translateY(0)' }]
    if (drawn) {
      now.card.dataset['ground'] = ''
      now.card.append(drawn.frame)
      runs.push(drawn.moves.animate(down(ground), clock))
    }
    if (under) {
      // (The box's own ground is drawn over it.)
      now.card.before(under.frame)
      runs.push(under.frame.animate(down(cut), clock), under.ground.animate(down(-cut), clock))
    }
    for (const [el, from] of fades) runs.push(el.animate([{ opacity: from }, { opacity: 1 }], clock))
    begin(runs, clock.began)
    // (Over the chat, which is drawn on under it: 08-composer.css.)
    foot.dataset['goes'] = ''
    const next = going = { by: by + (before?.by ?? 0) * left, edge, tops, moves, fades: [...fades.keys()], runs, ends: () => {
      sent?.ends()
      drawn?.frame.remove()
      under?.frame.remove()
      delete now.card.dataset['ground']
      delete foot.dataset['goes']
    } }
    void Promise.allSettled(runs.map((one) => one.finished)).then(() => { if (going === next) { stop(); list.there() } })
  }

  // What he did in it that it changes for: over as soon as the page has drawn the answer to it.
  let did: 'click' | 'input' | null = null
  // Files he picks are an input too, but nothing he writes: their strip comes in as any other bar.
  const does = (e: Event) => { if (e.type === 'input' && (e.target as Element).matches('[type=file]')) return; did = e.type as 'click' | 'input'; setTimeout(() => { did = null }) }
  foot.addEventListener('click', does, true)
  foot.addEventListener('input', does, true)
  const counts = (n: Node): n is HTMLElement => n instanceof HTMLElement && !n.matches(APART), still = () => reducedMotion() || !glides()
  const changes = new MutationObserver((records) => {
    // The bar of picked messages takes the place of the whole foot, or gives it back. The rows go by themselves then (Chat.tsx),
    // and with them what stands over the box.
    if (records.some((r) => r.target === foot && [...r.addedNodes, ...r.removedNodes].some((n) => n instanceof Element && n.matches('.selection-dock')))) {
      const by = foot.offsetHeight - high
      stop()
      note()
      if (Math.abs(by) >= 1 && !still()) dock()?.animate([{ translate: `0 ${by}px` }, { translate: '0 0' }], { duration: TAP_GLIDE.ms, easing: 'ease-in-out' })
      return list.there()
    }
    let came: HTMLElement[] = [], gone: HTMLElement[] = []
    const turned = new Map<HTMLElement, boolean>()
    for (const r of records) {
      const box = r.target as Element
      if (r.type === 'attributes') {
        // The last files have gone from their strip.
        if (box.matches('.upload-row.going')) gone.push(box as HTMLElement)
        continue
      }
      if (!box.matches('.footer, .composer-box')) {
        const bar = box.closest<HTMLElement>('.composer-box > *, .footer > :not(.composer-box)')
        if (bar && counts(bar) && !bar.matches('.upload-row') && [...r.addedNodes, ...r.removedNodes].some((n) => !(n instanceof Element && n.matches('.moving-ground')))) turned.set(bar, turned.get(bar) || [...r.addedNodes].some((n) => n instanceof Element && n.matches('[role=alert], [role=status]')))
        continue
      }
      came.push(...[...r.addedNodes].filter(counts))
      gone.push(...[...r.removedNodes].filter(counts).filter((n) => !n.matches('.going')))
    }
    came = came.filter((el) => el.isConnected && el.offsetHeight > 0 && !/absolute|fixed/.test(getComputedStyle(el).position))
    gone = gone.filter((el) => !came.includes(el))
    for (const el of came) if (el.matches('.upload-row')) changes.observe(el, { attributes: true, attributeFilter: ['class'] })
    if (!came.length && !gone.length && !turned.size) return
    // One he writes in is as tall as his words at once, as the box is.
    if (did === 'input' || still()) return note()
    const own = came.length && gone.length ? did === 'click' || came.at(-1)!.matches(OWN) : [...came, ...gone].every((el) => el.matches(OWN)) && (!turned.size || did === 'click')
    goes(own, came, [...turned].flatMap(([bar, words]) => (words ? [bar] : [])))
  })
  changes.observe(foot, { childList: true, subtree: true })
  // A notice stands over the box, and the chat ends above it (notices.tsx): that room comes and goes the same way.
  const room = () => foot.style.getPropertyValue('--notice-keep')
  let kept = room()
  const notices = new MutationObserver(() => {
    if (room() === kept) return
    kept = room()
    if (still()) note()
    else goes(false)
  })
  notices.observe(foot, { attributes: true, attributeFilter: ['style'] })
  // A button in it that is still on its way stays under the finger that has come down on it.
  let held: Going | undefined
  const hold = () => {
    held = going
    held?.runs.forEach((run) => run.pause())
    if (held) list.held(true)
  }
  const free = () => {
    const of = held
    held = undefined
    if (of) setTimeout(() => {
      if (going === of) of.runs.forEach((run) => run.play())
      list.held(false)
    })
  }
  const doc = foot.ownerDocument
  foot.addEventListener('pointerdown', hold, true)
  doc.addEventListener('pointerup', free, true)
  doc.addEventListener('pointercancel', free, true)
  return () => {
    changes.disconnect()
    notices.disconnect()
    sizes.disconnect()
    foot.removeEventListener('click', does, true)
    foot.removeEventListener('input', does, true)
    foot.removeEventListener('pointerdown', hold, true)
    doc.removeEventListener('pointerup', free, true)
    doc.removeEventListener('pointercancel', free, true)
    stop()
    list.there()
  }
}
