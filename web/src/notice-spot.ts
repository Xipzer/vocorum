// Where the connection's pill stands (App.tsx OfflineNotice): over no control, whatever is open, and never over what it does not
// belong to. It has three places in the stylesheet (styles/53-offline-skeleton-gaps.css): under a chat's header, over a phone's
// own bar in the channel list, and at the window's foot. The view says which is its own; a layer that covers that place sends
// it to one it leaves free, or to the foot of its own card, above the bar that card may keep there (Sheet.tsx `foot`, a
// dialog's buttons). A panel over the middle of a chat (its threads, on a computer) leaves the message box in reach: the pill
// stands above that one too.
// It lives in what it stands on, so it goes where that goes and lies under what comes over it: a phone's chat, its list, a page
// or a card over them. On a computer and an iPad, with none open, that is the window. So there is a pill for each, and only the
// one that is `up` is in sight. From one to the next the first springs away, and the other comes once nothing moves; while a
// slide or a finger moves what one is on, the stylesheet keeps it away, by the marks the slide itself sets (nav-slide.ts,
// sheet-move.ts).

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { layerCards, layerOf, layerOver, restsAt, watchLayers } from './layers.ts'
import { reducedMotion } from './motion.ts'
import { navMoves } from './nav-slide.ts'
import { usePanes } from './panes.tsx'

export type Spot = 'head' | 'list' | 'foot'
/** `key`: the pill that is drawn there, one for each place and card. `on`: the card it stands over, and `host` what is drawn with
 *  that and holds the pill. `bar`: how much of the foot of that, or of the window, the card's own bar takes, or the message box. */
type Place = { key: string; in: 'chat' | 'list' | 'card' | 'window'; spot: Spot; on?: HTMLElement; host?: HTMLElement | null; bar?: number }
const cards = new WeakMap<Element, number>()
let seen = 0
const placeAt = (where: Place['in'], spot: Spot, over: Pick<Place, 'on' | 'host' | 'bar'> = {}): Place => {
  if (over.on && !cards.has(over.on)) cards.set(over.on, ++seen)
  return { key: `${where} ${spot} ${over.on ? cards.get(over.on) : ''}`, in: where, spot, ...over }
}

/** What a chat that is in view keeps at its foot. */
const chatFoot = () => [...document.querySelectorAll<HTMLElement>('.chat .footer, .chat .archived-bar')].find((el) => el.offsetHeight) ?? null
const appAt = () => document.querySelector('.app')!.getBoundingClientRect()
/** What holds the pill over a card: all that is drawn with it, its dim too, if that has the window's whole edge there. Null: the
 *  window itself does, over a popout and on the dim above a drawer. */
const holds = (card: HTMLElement, spot: Spot) => {
  const layer = layerOf(card), { left, top, right } = restsAt(layer), app = appAt()
  return left <= app.left && right >= app.right && (spot !== 'head' || top <= app.top) ? layer : null
}
/** A picture and its editor, on the whole window, lie over the pill as over all else: it stays where it is, out of sight. */
const counts = (card: HTMLElement) => {
  const { left, top, right } = restsAt(card), app = appAt()
  return left > app.left || top > app.top || right < app.right || !(Number(getComputedStyle(layerOf(card)).zIndex) >= Number(getComputedStyle(document.documentElement).getPropertyValue('--z-editor')))
}
/** Nothing moves it on its way in or out. What goes round for ever is no such move. */
const still = (card: Element) => {
  for (let at: Element | null = card; at; at = at.parentElement) if (at.getAnimations().some((a) => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime))) return false
  return true
}
/** What is so around a pill stands on the pill itself: a menu or a sheet lies over the page (`data-menu`), its chat has the bar of
 *  new messages up (`data-new-bar`), and on the window's own, which does not lie in the chat, that a finger moves that
 *  (`data-swiping`, as the chat has it). Where the stylesheet looked for these itself, from the page or the chat down (:has()),
 *  WebKit worked out the styles of the whole chat again for each menu that opened. */
const mark = () => {
  const chats = [...document.querySelectorAll<HTMLElement>('.app > .chat')], list = document.querySelector('.app > .sidebar')
  const menu = Boolean(document.querySelector('body > .sheet-layer, body > .overlay')), held = chats.find((c) => 'swiping' in c.dataset)?.dataset['swiping']
  for (const pill of document.querySelectorAll<HTMLElement>('.offline-pill')) {
    const own = pill.closest<HTMLElement>('.chat')
    pill.toggleAttribute('data-menu', menu)
    pill.toggleAttribute('data-new-bar', (own ? [own] : chats).some((c) => c.querySelector(':scope > .jump-dock.top > .new-bar')))
    if (own || held === undefined) pill.removeAttribute('data-swiping')
    else pill.setAttribute('data-swiping', held)
  }
  list?.toggleAttribute('data-pill', Boolean(list.querySelector(':scope > .offline-pill')))
}
export type Pill = { key: string; in: Place['in']; spot: Spot; /** Null: the window. */ host: HTMLElement | null; /** The one he is told of. */ told: boolean; up: boolean; /** It stands over a card. */ over?: boolean; bar?: number; /** The window's own, in the place of a chat's or the list's. */ twin?: boolean }

/** The pills to draw while there is something to say (`on`), and until the last has left. `chat`: its place in the chat or page he is in; `listed`: a phone's list lies over that. */
export function usePlaces(on: boolean, chat: Spot, listed: boolean, phone: boolean) {
  const home = phone && listed ? 'list' : chat
  // What its places are measured on, at the window itself.
  const ruler = useRef<HTMLDivElement>(null)
  const [drawn, setDrawn] = useState(on)
  if (on && !drawn) setDrawn(true)
  const [want, setWant] = useState<Place | null>(null)
  const [{ up, last }, setUp] = useState<{ up: Place | null; /** The one that was up last. */ last: Place | null }>({ up: null, last: null })
  // The cards that are open, and those that went since it last stood.
  const open = useRef(new Set<HTMLElement>())

  const settle = () => {
    const el = ruler.current
    if (!on || !el) return setWant(null)
    const style = getComputedStyle(el), left = (innerWidth - el.offsetWidth) / 2, height = el.offsetHeight
    const under = (top: number) => layerOver({ left, right: left + el.offsetWidth, top, bottom: top + height }, counts)
    const over = (at: Spot) => {
      const far = parseFloat(style.getPropertyValue(`--spot-${at}`)) || 0
      return under(at === 'head' ? far : innerHeight - far - height)
    }
    const covers = over(home), spot: Spot = !covers ? home : home !== 'head' && !over('head') ? 'head' : 'foot'
    const card = !covers ? null : spot === 'head' ? covers : over('foot'), host = card && holds(card, spot)
    // The bar it stands on at a foot: the card's own, or the message box, where nothing lies over the pill there.
    const box = spot === 'foot' && !card ? chatFoot() : null
    const bar = spot !== 'foot' ? null : card ? card.querySelector<HTMLElement>('.sheet-scroll + *, .modal-footer') : box && !under(restsAt(box).top - 8 - height) ? box : null
    const next = placeAt(host ? 'card' : covers || !phone ? 'window' : listed ? 'list' : 'chat', spot, { on: card ?? undefined, host, bar: bar ? (host ? restsAt(host).bottom : innerHeight) - restsAt(bar).top + 8 : 0 })
    setWant((was) => (was?.key === next.key && was.bar === next.bar ? was : next))
  }
  const live = useRef(settle)
  live.current = settle
  // Before the frame is drawn: it is never seen in a place it does not keep.
  useLayoutEffect(() => { mark(); settle() })
  useLayoutEffect(() => {
    if (!drawn) return
    const watch = new MutationObserver((told) => { if (told.some((t) => t.type === 'childList')) follow(); mark() })
    const follow = () => {
      watch.disconnect()
      for (const el of document.querySelectorAll('body, .app, .app > .chat > .jump-dock.top')) watch.observe(el, { childList: true })
      for (const chat of document.querySelectorAll('.app > .chat')) watch.observe(chat, { childList: true, attributeFilter: ['data-swiping'] })
    }
    follow()
    return () => watch.disconnect()
  }, [drawn])
  useEffect(() => {
    if (!drawn) return
    const again = () => live.current()
    // A card is told of before it stands (a popout is placed once it was measured) and grows as its rows come; words of
    // more lines make the message box taller.
    const sizes = new ResizeObserver(again)
    const follow = () => {
      sizes.disconnect()
      for (const el of layerCards()) open.current.add(el)
      for (const el of [...layerCards(), chatFoot()]) if (el) sizes.observe(el)
      again()
    }
    follow()
    const off = watchLayers(follow)
    window.addEventListener('resize', again)
    return () => { off(); sizes.disconnect(); window.removeEventListener('resize', again) }
  }, [drawn])

  // One goes, then the other comes, once the first has gone and nothing moves any more. Turned round before that, the one that
  // was leaving comes back from where it is.
  useLayoutEffect(() => {
    if (want ? up?.key === want.key : on || !drawn) return void (want && up !== want && setUp({ up: want, last: want }))
    setUp({ up: null, last })
    const turns = last?.key === want?.key
    const gone = () => [...document.querySelectorAll('.offline-pill')].every((el) => (turns && el.matches('.offline-notice, [data-twin]')) || getComputedStyle(el).visibility === 'hidden')
    const stands = () => gone() && (!want || (!navMoves() && [...open.current].every(still)))
    const go = () => {
      open.current = new Set(layerCards())
      setUp({ up: want, last: want })
      if (!want) setDrawn(false)
    }
    // (Nothing is drawn while the page is hidden, so nothing would be seen to have gone.)
    if (reducedMotion() || document.hidden || stands()) return go()
    const look = () => { if (stands()) go(); else frame = requestAnimationFrame(look) }
    let frame = requestAnimationFrame(look)
    return () => cancelAnimationFrame(frame)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- where it is now is only asked for as its place changes
  }, [want, on])

  const panes = usePanes(drawn && phone)
  // The next chat's pill goes on where the last one's was, also in the middle of its spring, of the green or of a flash: the
  // window's own is in step with that. Made anew it has nothing to set off from, so it is put as it was before, at once, and
  // each of its moves from there is then put as far as that one's is.
  useLayoutEffect(() => {
    const pill = panes.chat?.querySelector<HTMLElement>(':scope > .offline-pill[data-up]'), own = ruler.current
    if (!pill || !own) return
    const { says } = pill.dataset, parts = (of: HTMLElement) => [of, ...of.querySelectorAll<HTMLElement>('*')], mine = parts(pill), its = parts(own)
    for (const el of mine) el.style.transition = 'none'
    pill.removeAttribute('data-up')
    if (says === 'back') pill.dataset['says'] = 'failed'
    void getComputedStyle(pill).translate
    for (const el of mine) el.style.transition = ''
    pill.dataset['up'] = 'true'
    pill.dataset['says'] = says
    const at = (a: Animation, of: HTMLElement[]) => of.indexOf((a.effect as KeyframeEffect).target as HTMLElement), runs = own.getAnimations({ subtree: true })
    for (const move of pill.getAnimations({ subtree: true })) if (move instanceof CSSTransition) {
      const run = runs.find((r) => r instanceof CSSTransition && r.transitionProperty === move.transitionProperty && at(r, its) === at(move, mine))
      if (!run) move.finish()
      // (None yet: that one sets off in this frame too.)
      else if (run.startTime !== null) move.startTime = run.startTime
    }
    for (const run of runs) if (!(run instanceof CSSTransition || run instanceof CSSAnimation)) {
      const flash = mine[at(run, its)]?.animate((run.effect as KeyframeEffect).getKeyframes(), run.effect!.getTiming())
      if (flash) flash.startTime = run.startTime
    }
  }, [panes.chat])

  const pills: Pill[] = []
  if (!drawn) return { pills, ruler }
  // (Turned round on its way out, it is still the last one, until it is known where the next is wanted.)
  const told = (on && want) || last
  // As it is now: a bar can have changed since it came up there.
  const bar = ({ key }: Place) => [want, last].find((p) => p?.key === key)?.bar
  const draw = (at: Place, host = at.host ?? null, here = true) => {
    if (!pills.some((p) => p.key === at.key)) pills.push({ key: at.key, in: at.in, host, spot: at.spot, told: told?.key === at.key, up: here && on && up?.key === at.key, over: Boolean(at.on), bar: bar(at) })
  }
  for (const at of [want, last]) if (at?.in === 'window' || at?.in === 'card') draw(at)
  if (!phone) draw(placeAt('window', home))
  else {
    const own = placeAt('chat', chat), list = placeAt('list', 'list'), here = listed ? list : own
    if (panes.chat) draw(own, panes.chat, !listed)
    if (panes.list) draw(list, panes.list, listed)
    // The window's own, in step with the one of them that is up. It is seen instead, by the stylesheet, where that has to be
    // over more than what it lives in: from one chat to another with it in the same place, and over a menu's dim.
    pills.push({ key: `twin ${here.spot}`, in: 'window', host: null, spot: here.spot, told: false, up: on && up?.key === here.key, bar: bar(here), twin: true })
  }
  // In one order, whichever comes or goes: one that is moved in the page loses its transition and is gone at once.
  pills.sort((a, b) => (a.key < b.key ? -1 : 1))
  return { pills, ruler }
}
