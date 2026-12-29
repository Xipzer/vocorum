// The walkthrough's ring and its words, over the real app. All of the app stays usable. It goes on when the step is done, back
// when its control is gone again (a hold let go too early), and ends by Escape or a press beside it.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { topicOf, type Device } from '../../../src/help/topics.ts'
import { threadTakesDelivery } from '../busy-contract.ts'
import { goTo } from '../layers.ts'
import { listen } from '../perf.ts'
import { agentIn, store } from '../store.ts'
import { isDesktop, useDesktop } from '../viewport.ts'
import { worksNow } from '../working.ts'
import { findAt, setWalk, useWalk, type Goes, type Running } from './walk.ts'
import { walkOf, type At, type Done, type Walk, type WalkStep } from './walks.ts'
import { Words } from './Words.tsx'

type Seen = { count: number; at: string }
const valueAt = (at: string | string[], goes: Goes) => (findAt(at, goes) as HTMLTextAreaElement | undefined)?.value.trim() ?? ''
const isDone = (done: Exclude<Done, { typed: unknown }>, was: Seen, goes: Goes) => 'seen' in done ? Boolean(findAt(done.seen, goes))
  : 'gone' in done ? !findAt(done.gone, goes)
  : 'more' in done ? document.querySelectorAll(done.more).length > was.count
  // An empty field alone may be one he cleared himself.
  : !valueAt(done.sent, goes) && (document.querySelectorAll('.message').length !== was.count || location.hash !== was.at)
const asItBegins = (step?: WalkStep): Seen => ({ count: document.querySelectorAll(step && 'more' in step.done ? step.done.more : '.message').length, at: location.hash })

const newest = (threads: Array<{ id: string }>) => threads.map((t) => t.id).sort((a, b) => b.localeCompare(a))[0]
const agentThreads = () => store.data.state?.threads.filter((t) => !t.thread_metadata?.archived && store.data.sessions[t.id]) ?? []
/** A thread at work, the newest of them. */
const busyThread = () => newest(agentThreads().filter((t) => threadTakesDelivery(store.data.state!, store.data.sessions[t.id]!) && worksNow(t.id)))
/** A channel whose agent takes a job: of the server he is in first. */
const projectChannel = () => store.data.state?.channels.find((c) => c.type === 0 && agentIn(store.data.state, c))?.id
/** The thread he was in last, if an agent is in it, or the newest one. */
let lastChat = ''
const someThread = () => agentThreads().find((t) => t.id === lastChat)?.id ?? busyThread() ?? newest(agentThreads())

// The first step of a new hub stands at the start of its first channel (Welcome).
const CONNECT: Walk = { from: 'project', steps: () => [{ say: 'Begin here. Then you can give it a job.', at: '.welcome-step', done: { seen: '[role="dialog"], .settings-layer' } }] }

/** What the app does for it: open a chat, and show a phone's list. */
type Way = { open: (id: string) => void; list: () => void }
let way: Way
/** What a walkthrough has nothing to show itself on yet, in a line, and the way there. */
export type Missing = { say: string; label: string; go: () => void }
/** Begins it, or says what is missing. */
export function startWalk(topic: Running['topic'], then?: Running['topic']): Missing | null {
  const walk = walkOf(topic.id, isDesktop() ? 'computer' : 'touch')!, project = projectChannel()
  const id = walk.from === 'busy' ? busyThread() : walk.from === 'project' ? project : walk.from === 'list' ? '' : someThread()
  if (id !== undefined) {
    if (id) way.open(id)
    if (/list$/.test(walk.from)) way.list()
    setWalk({ topic, walk, step: 0, goes: { id, in: store.channel(id)?.parent_id ?? '' }, then })
    return null
  }
  const home = store.data.state?.channels.find((c) => c.type === 0)?.id
  return project
    ? { say: walk.from === 'busy' ? 'No agent works right now. Give one a job first.' : 'There is no thread yet. Give an agent a job first.', label: 'Show me how', go: () => void startWalk(topicOf('first-job')!, topic) }
    : { say: 'No agent is here yet. Connect one first.', label: 'Show me where', go: () => { if (home) { way.open(home); setWalk({ topic, walk: CONNECT, step: 0, goes: { id: home, in: '' } }) } } }
}

const GAP = 12, EDGE = 8, ROOM = 5
/** Where the words stand that are about nothing on the screen: under the title bar and a chat's header. */
const HEAD = 96
/** A control that is not there by then does not come. */
const LATE_MS = 4000
const SETTLE_MS = 3000
/** Longest the ring waits for a page that is still coming. */
const REST_MS = 1200
/** It is on its way: it, or the page it is on, still moves in. */
const moving = (el: HTMLElement) => { for (let e: Element | null = el; e; e = e.parentElement) if (e.getAnimations().some((a) => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity)) return true; return false }
/** So close to the foot of its page a row is not in view yet: a page that still unfolds would have it there or in the middle, as it happens. */
const FOOT = 64
/** Into view, where a list or a page has it further down. `again`: it was brought before, to the end of a page that has grown since. Says whether it was. */
function bring(el: HTMLElement, again: boolean) {
  const r = el.getBoundingClientRect(), y = r.top + r.height / 2, top = document.elementFromPoint(r.left + r.width / 2, y)
  // Under the foot of its list lies what the list is in, which has the control in it too.
  let cut = false
  for (let e = el.parentElement; e && !cut; e = e.parentElement) if (e.scrollHeight > e.clientHeight && getComputedStyle(e).overflowY !== 'visible') { const list = e.getBoundingClientRect(); cut = y < list.top || y > list.bottom - FOOT }
  const far = again || cut || !top || !(el.contains(top) || top.contains(el))
  if (far) el.scrollIntoView({ block: 'center' })
  // A menu at half height comes up for a choice that has the focus (Sheet.tsx).
  if (el.getBoundingClientRect().bottom > innerHeight) el.focus({ preventScroll: true })
  return far
}
/** Round all of a list's rows he may pick from, as far as the list shows them. */
function roundAll(el: HTMLElement, at: At) {
  const list = el.closest('.sidebar, [role=dialog]')?.getBoundingClientRect(), rows = [...document.querySelectorAll<HTMLElement>([at].flat().join())].map((one) => one.getBoundingClientRect()).filter((r) => r.height > 0)
  const top = Math.max(list?.top ?? 0, Math.min(...rows.map((r) => r.top))), left = Math.min(...rows.map((r) => r.left))
  return new DOMRect(left, top, Math.max(...rows.map((r) => r.right)) - left, Math.min(list?.bottom ?? innerHeight, Math.max(...rows.map((r) => r.bottom))) - top)
}
/** `side`: beside a list, whose other rows are not to be covered. */
type Place = { left: number; top: number; tip: number; on: 'above' | 'below' | 'right' | 'alone' }
type Spot = { left: number; top: number; width: number; height: number; round: string }

export function WalkHost({ open, list, chat }: Way & { chat: string | null | undefined }) {
  const run = useWalk()
  way = { open, list }
  useEffect(() => { if (chat) lastChat = chat }, [chat])
  return run ? createPortal(<Steps key={`${run.topic.id} ${run.walk === CONNECT}`} run={run} walk={run.walk} />, document.body) : null
}

function Steps({ run, walk }: { run: Running; walk: Walk }) {
  // The words of the step are enough: a tip of the app's own would lie over or under them (help.css).
  useEffect(() => { document.documentElement.dataset['walk'] = walk.end ? 'ends' : ''; return () => { delete document.documentElement.dataset['walk'] } }, [walk])
  const device: Device = useDesktop() ? 'computer' : 'touch', steps = useMemo(() => walk.steps(device), [walk, device]), goes = run.goes
  const last = typeof walk.end === 'function' ? walk.end(device) : walk.end, endAt = typeof walk.endAt === 'function' ? walk.endAt(device) : walk.endAt
  const step = steps[run.step], over = !step, shown = step ?? { ...steps.at(-1), at: endAt ?? steps.at(-1)!.at, lacks: walk.lacks }
  const picks = over && walk.picks === device
  const [lacks, setLacks] = useState(false)
  const [spot, setSpot] = useState<Spot | null>(null)
  const card = useRef<HTMLDivElement>(null), box = useRef<{ top: number; bottom: number; right: number; list: boolean } | null>(null)
  const to = (n: number) => setWalk(n === steps.length && !last ? null : { ...run, step: n })

  useLayoutEffect(() => {
    let frame = 0, timer = 0, stood = '-', drawn = '', quiet = 0, gone = 0, text = '', since = 0, been = false, moved = false, brought = false, looks = 0, rests = false
    const from = performance.now()
    setLacks(false)
    setSpot(null)
    const before = asItBegins(step)
    const look = () => {
      const what = step?.done
      if (what && 'typed' in what) {
        // Written is what he has stopped writing: it does not go on in the middle of a word.
        const now = valueAt(what.typed, goes)
        if (now !== text) { text = now; since = performance.now() }
        if (now && performance.now() - since > 900) return to(run.step + 1)
      } else if (what && isDone(what, before, goes)) return to(run.step + 1)
      const el = findAt(shown.at, goes)
      if (el) been = true
      // A page still fills itself: until the step has stood for a moment, or he moves it himself, its control is kept in view.
      if (el && !moved && performance.now() - from < SETTLE_MS && ++looks % 12 === 1) brought = bring(el, brought)
      if (shown.at.length && !been && performance.now() - from > LATE_MS) setLacks(true)
      else if (been) setLacks(false)
      // Its control went with what the step before brought, and that one's is there again: it is to be done anew.
      if (!el && step && run.step > 0) { const prior = steps[run.step - 1]!; if (++gone > 30 && findAt(prior.at, goes) && !('seen' in prior.done && findAt(prior.done.seen, goes))) return to(run.step - 1) } else gone = 0
      // What it belongs to: the words lie on none of a menu's choices, nor on those of the menu a row opens beside it.
      const list = el?.closest('.hold-ways, .welcome-steps, [role=menu], .settings-nav, .sidebar'), all = list?.matches('.hold-ways, .welcome-steps') ? [...list.querySelectorAll('.hold-way, .welcome-step')] : list ? [list, ...(list.closest('.sheet-layer')?.querySelectorAll('.sheet-fly') ?? [])] : el ? [el.closest('.wait-panel') ?? el] : []
      const r = el && (picks ? roundAll(el, shown.at) : el.getBoundingClientRect()), rects = all.map((one) => one.getBoundingClientRect()), top = picks && r ? r.top : Math.min(...rects.map((one) => one.top)), bottom = picks && r ? r.bottom : Math.max(...rects.map((one) => one.bottom)), right = Math.max(...rects.map((one) => one.right))
      const now = r ? [r.left, r.top, r.width, r.height, top, bottom, right].map(Math.round).join() : ''
      quiet = now === stood ? quiet + 1 : 0
      stood = now
      // The ring comes once the page it is on stands, and from then on goes with it.
      if (el && !rests) rests = (quiet > 2 && !moving(el)) || performance.now() - from > REST_MS
      if (rests && now !== drawn) {
        drawn = now
        box.current = r ? { top, bottom, right, list: Boolean(list) } : null
        setSpot(r && el ? { left: r.left - ROOM, top: r.top - ROOM, width: r.width + 2 * ROOM, height: r.height + 2 * ROOM, round: `calc(${getComputedStyle(el).borderRadius.split(' ')[0]} + ${ROOM}px)` } : null)
      }
      // As fast as the screen while something moves, a few times a second once it stands.
      if (quiet < 60) frame = requestAnimationFrame(look)
      else timer = window.setTimeout(look, 150)
    }
    look()
    const his = () => { moved = true }
    const offs = [listen(window, 'wheel', his, { passive: true }), listen(window, 'touchmove', his, { passive: true })]
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); for (const off of offs) off() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.step, over])

  useEffect(() => {
    const mine = (at: EventTarget | null) => at instanceof Element && Boolean(card.current?.contains(at) || findAt(shown.at, goes)?.contains(at) || [shown.near, '.hold-ways', '.wait-panel'].some((s) => s && at.closest(s)))
    // A press beside ends it; a list that is only pulled or scrolled does not.
    let down: { x: number; y: number } | null = null
    const press = (e: PointerEvent) => { down = mine(e.target) ? null : { x: e.clientX, y: e.clientY } }
    const lift = (e: PointerEvent) => { if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 10) setWalk(null); down = null }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); setWalk(null) } }
    window.addEventListener('pointerdown', press, true)
    window.addEventListener('pointerup', lift, true)
    window.addEventListener('keydown', key, true)
    return () => { window.removeEventListener('pointerdown', press, true); window.removeEventListener('pointerup', lift, true); window.removeEventListener('keydown', key, true) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.step])

  // The words stand clear of what they speak of: beside a list if there is room, over its choices if not; else under the control, or
  // over it in the lower half of the window.
  const [at, setAt] = useState<Place | null>(null)
  useLayoutEffect(() => {
    const el = card.current, about = box.current
    if (!el || !spot || !about) return setAt(el && (lacks || !shown.at.length) ? { left: Math.max(EDGE, (innerWidth - el.offsetWidth) / 2), top: HEAD, tip: 0, on: 'alone' } : null)
    const w = el.offsetWidth, h = el.offsetHeight, middle = spot.left + spot.width / 2, across = spot.top + spot.height / 2
    if (about.list && about.right + ROOM + GAP + w + EDGE <= innerWidth) {
      const top = Math.max(EDGE, Math.min(across - h / 2, innerHeight - h - EDGE))
      return setAt({ left: about.right + ROOM + GAP, top, tip: across - top, on: 'right' })
    }
    // A list as high as the window has no over: there its other rows give way.
    const whole = about.bottom - about.top > innerHeight - 2 * (h + GAP + EDGE), [head, foot] = whole ? [spot.top + ROOM, spot.top + spot.height - ROOM] : [about.top, about.bottom]
    const above = (about.list && !whole && !picks) || head > innerHeight / 2 || foot + GAP + h > innerHeight
    const left = Math.max(EDGE, Math.min(middle - w / 2, innerWidth - w - EDGE))
    // What lies below the window (a sheet that is pulled up for the rest) is pointed at from its edge.
    setAt({ left, top: Math.min(Math.max(EDGE, above ? head - ROOM - GAP - h : foot + ROOM + GAP), innerHeight - h - GAP), tip: Math.max(16, Math.min(middle - left, w - 16)), on: above ? 'above' : 'below' })
  }, [spot, run.step, over, lacks])

  const back = <button type="button" className="button" onClick={() => { setWalk(null); goTo(`#/x/help/${run.topic.id}`) }}>Back to Help</button>
  const on = run.then && <button type="button" className="button success" onClick={() => { if (startWalk(run.then!)) { setWalk(null); goTo(`#/x/help/${run.then!.id}`) } }}>{run.then.title}</button>
  return (
    <>
      {spot && <i key={over ? 'over' : run.step} className="walk-ring" data-over={over || undefined} aria-hidden="true" style={{ left: spot.left, top: spot.top, width: spot.width, height: spot.height, borderRadius: spot.round }} />}
      <div ref={card} className="walk-card" role="status" data-on={at?.on} style={at ? { left: at.left, top: at.top, '--tip': `${at.tip}px` } as React.CSSProperties : { visibility: 'hidden' }}>
        <p><Words of={lacks ? shown.lacks ?? 'That is not here now.' : over ? last! : step.say} /></p>
        {over || lacks ? (!lacks && on) || back : steps.length > 1 && <span className="walk-dots" aria-label={`Step ${run.step + 1} of ${steps.length}`}>{steps.map((_, i) => <i key={i} data-on={i === run.step || undefined} data-done={i < run.step || undefined} />)}</span>}
      </div>
    </>
  )
}
