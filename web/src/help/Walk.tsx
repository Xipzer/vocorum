// The walkthrough's ring and its words, over the real app. All of the app stays usable. It goes on when the step is done, back
// when its control is gone again (a hold let go too early), and ends by Escape or a press beside it.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { forDevice, topicOf, type Done, type Walk, type WalkStep } from '../../../src/help/topics.ts'
import { threadTakesDelivery } from '../busy-contract.ts'
import { goTo } from '../layers.ts'
import { agentIn, store } from '../store.ts'
import { useDesktop } from '../viewport.ts'
import { worksNow } from '../working.ts'
import { setWalk, useWalk, type Running } from './walk.ts'

const find = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].find((el) => el.getClientRects().length > 0)
type Seen = { count: number; at: string }
const isDone = (done: Exclude<Done, { typed: string }>, was: Seen) => 'seen' in done ? Boolean(find(done.seen))
  : 'more' in done ? document.querySelectorAll(done.more).length > was.count
  // An empty field alone may be one he cleared himself.
  : !(find(done.sent) as HTMLTextAreaElement | undefined)?.value.trim() && (document.querySelectorAll('.message').length !== was.count || location.hash !== was.at)
const asItBegins = (step?: WalkStep): Seen => ({ count: document.querySelectorAll(step && 'more' in step.done ? step.done.more : '.message').length, at: location.hash })

/** A thread at work, the newest of them. */
function busyThread(): string | undefined {
  const d = store.data
  return d.state?.threads.filter((t) => !t.thread_metadata?.archived && d.sessions[t.id] && threadTakesDelivery(d.state, d.sessions[t.id]!) && worksNow(t.id)).sort((a, b) => b.id.localeCompare(a.id))[0]?.id
}
/** A channel whose agent takes a job: of the server he is in first. */
const projectChannel = () => store.data.state?.channels.find((c) => c.type === 0 && agentIn(store.data.state, c))?.id

// The first step of a new hub stands at the start of its first channel (Welcome).
const CONNECT: Walk = { from: 'project', steps: [{ say: 'Begin here. Then you can give it a job.', at: '.welcome-step', done: { seen: '[role="dialog"], .settings' } }] }

/** What a walkthrough has nothing to show itself on yet, in a line, and the way there. */
export type Missing = { say: string; label: string; go: () => void }
/** Begins it, or says what is missing. */
export function startWalk(topic: Running['topic'], open: (id: string) => void, then?: Running['topic']): Missing | null {
  const walk = topic.walk!, project = projectChannel(), id = walk.from === 'busy' ? busyThread() : project
  if (id) {
    open(id)
    setWalk({ topic, walk, step: 0, then })
    return null
  }
  const home = store.data.state?.channels.find((c) => c.type === 0)?.id
  return project
    ? { say: 'No agent works right now. Give one a job first.', label: 'Show me how', go: () => void startWalk(topicOf('first-job')!, open, topic) }
    : { say: 'No agent is here yet. Connect one first.', label: 'Show me where', go: () => { if (home) { open(home); setWalk({ topic, walk: CONNECT, step: 0 }) } } }
}

const GAP = 12, EDGE = 8, ROOM = 5
type Spot = { left: number; top: number; width: number; height: number; round: string }

export function WalkHost({ open }: { open: (id: string) => void }) {
  const run = useWalk()
  return run ? createPortal(<Steps key={`${run.topic.id} ${run.walk === CONNECT}`} run={run} walk={run.walk} open={open} />, document.body) : null
}

function Steps({ run, walk, open }: { run: Running; walk: Walk; open: (id: string) => void }) {
  const steps = forDevice<WalkStep[]>(walk.steps, useDesktop() ? 'computer' : 'touch')
  const step = steps[run.step], over = !step, shown = step ?? steps.at(-1)!
  const [spot, setSpot] = useState<Spot | null>(null)
  const card = useRef<HTMLDivElement>(null), box = useRef<{ top: number; bottom: number; list: boolean } | null>(null)
  const to = (n: number) => setWalk(n === steps.length && !walk.end ? null : { ...run, step: n })

  useEffect(() => {
    let frame = 0, timer = 0, last = '', quiet = 0, gone = 0, text = '', since = 0
    const before = asItBegins(step)
    const look = () => {
      const what = step?.done
      if (what && 'typed' in what) {
        // Written is what he has stopped writing: it does not go on in the middle of a word.
        const now = (find(what.typed) as HTMLTextAreaElement | undefined)?.value.trim() ?? ''
        if (now !== text) { text = now; since = performance.now() }
        if (now && performance.now() - since > 900) return to(run.step + 1)
      } else if (what && isDone(what, before)) return to(run.step + 1)
      const el = find(over && 'seen' in shown.done ? shown.done.seen : shown.at)
      // Its control went, and the one before is there again: that step is to be done anew.
      if (!el && step && run.step > 0) { if (++gone > 30 && find(steps[run.step - 1]!.at)) return to(run.step - 1) } else gone = 0
      // What it belongs to: the words lie on none of a menu's choices.
      const list = el?.closest('.hold-ways, .welcome-steps'), all = list ? [...list.querySelectorAll('.hold-way, .welcome-step')] : el ? [el.closest('.wait-panel') ?? el] : []
      const rects = all.map((one) => one.getBoundingClientRect()), top = Math.min(...rects.map((one) => one.top)), bottom = Math.max(...rects.map((one) => one.bottom))
      const r = el?.getBoundingClientRect(), now = r ? [r.left, r.top, r.width, r.height, top, bottom].map(Math.round).join() : ''
      quiet = now === last ? quiet + 1 : 0
      if (now !== last) {
        last = now
        box.current = r ? { top, bottom, list: Boolean(list) } : null
        setSpot(r && el ? { left: r.left - ROOM, top: r.top - ROOM, width: r.width + 2 * ROOM, height: r.height + 2 * ROOM, round: `calc(${getComputedStyle(el).borderRadius.split(' ')[0]} + ${ROOM}px)` } : null)
      }
      // As fast as the screen while something moves, a few times a second once it stands.
      if (quiet < 60) frame = requestAnimationFrame(look)
      else timer = window.setTimeout(look, 150)
    }
    look()
    return () => { cancelAnimationFrame(frame); clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.step, over])

  useEffect(() => {
    const mine = (at: EventTarget | null) => at instanceof Element && Boolean(card.current?.contains(at) || [shown.at, shown.near, '.hold-ways', '.wait-panel'].some((s) => s && at.closest(s)))
    const press = (e: Event) => { if (!mine(e.target)) setWalk(null) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); setWalk(null) } }
    window.addEventListener('pointerdown', press, true)
    window.addEventListener('keydown', key, true)
    return () => { window.removeEventListener('pointerdown', press, true); window.removeEventListener('keydown', key, true) }
  }, [shown])

  // The words stand clear of what they speak of: over a list of choices and in the lower half of the window, else under it.
  const [at, setAt] = useState<{ left: number; top: number; tip: number; above: boolean } | null>(null)
  useLayoutEffect(() => {
    const el = card.current, about = box.current
    if (!el || !spot || !about) return setAt(null)
    const w = el.offsetWidth, h = el.offsetHeight, middle = spot.left + spot.width / 2, above = about.list || about.top > innerHeight / 2 || about.bottom + GAP + h > innerHeight
    const left = Math.max(EDGE, Math.min(middle - w / 2, innerWidth - w - EDGE))
    setAt({ left, top: Math.max(EDGE, above ? about.top - ROOM - GAP - h : about.bottom + ROOM + GAP), tip: Math.max(16, Math.min(middle - left, w - 16)), above })
  }, [spot, run.step, over])

  const back = <button type="button" className="button" onClick={() => { setWalk(null); goTo(`#/x/help/${run.topic.id}`) }}>Back to Help</button>
  const on = run.then && <button type="button" className="button success" onClick={() => { if (startWalk(run.then!, open)) { setWalk(null); goTo(`#/x/help/${run.then!.id}`) } }}>{run.then.title}</button>
  return (
    <>
      {spot && <i key={over ? 'over' : run.step} className="walk-ring" data-over={over || undefined} aria-hidden="true" style={{ left: spot.left, top: spot.top, width: spot.width, height: spot.height, borderRadius: spot.round }} />}
      <div ref={card} className="walk-card" role="status" data-above={at?.above || undefined} style={at ? { left: at.left, top: at.top, '--tip': `${at.tip}px` } as React.CSSProperties : { visibility: 'hidden' }}>
        <p>{over ? walk.end : shown.say}</p>
        {over ? on ?? back : steps.length > 1 && <span className="walk-dots" aria-label={`Step ${run.step + 1} of ${steps.length}`}>{steps.map((_, i) => <i key={i} data-on={i === run.step || undefined} data-done={i < run.step || undefined} />)}</span>}
      </div>
    </>
  )
}
