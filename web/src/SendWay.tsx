// In a thread whose agent takes it, a message can reach the agent four ways. While it works:
// interrupt (as always, and what Enter and a tap on Send do), add (read after the current step,
// nothing stopped), queue behind the current work, or ask in a fork (a new thread that answers
// while the run goes on). While it does not: send, or fork; add and queue are shown but have
// nothing to add to or wait behind. The ways are offered from the send button
// (SendChoices.tsx): a hold on a phone, icons in the box on a desktop. The line above the
// box says who works, what waits in the agent's queue, and when the agent sleeps.
// Offered only where the hub offers it and the thread's bot takes it (busy-contract.ts):
// elsewhere there is nothing of this and the message box is as it always was.

import { awayLine } from './computer-away.ts'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { LoadingMark } from './LoadingRows.tsx'
import { useFades, useKept } from './LineParts.tsx'
import type { HubState, Message, SessionSummary } from './api.ts'
import { deliveryOf, deliveryOffered, queuedOf, sleepOf, threadTakesDelivery, type Delivery, type Sleep, type QueueAction, type QueueItem, type QueueMerge, type QueuePart } from './busy-contract.ts'
import { Icon, type IconName } from './icons.tsx'
import { useHubGone } from './hub-away.ts'
import { NotLoaded } from './NotLoaded.tsx'
import { RunTime, Tally, Wakes } from './Tally.tsx'
import type { Ends } from '../../src/ends.ts'
import { useSlides } from './slides.ts'
import { runningCount, useWork, WorkUnread } from './JobCard.tsx'
import { backgroundOf } from './background.ts'
import { live, type Job } from './jobs.ts'
import { placeInFoot } from './foot-grows.ts'
import { FOOT, KEYBOARD_EVENT, keyboardLift } from './keyboard.ts'
import { GrowsOut, type Shape } from './grows-out.ts'
import { motionAt } from './motion.ts'
import { queueName, queueAct, queueMark, queueMerge, rereadQueue, useThreadQueue } from './queue.ts'
import { wordsInto } from './outbox.ts'
import { replyIn, setReply } from './reply.ts'
import { Confirm } from './Confirm.tsx'
import { Switch } from './Switch.tsx'
import { TextRow, wholeWords, wordsIn } from './copy-menu.tsx'
import { HoldRow, type RowAction } from './HoldRow.tsx'
import { liveRows } from './live-rows.ts'
import { sessionActions } from './Sheet.tsx'
import { explain } from './Tooltip.tsx'
import { onLayer, useLayer } from './layers.ts'
import { toldSession } from './kept-fleet.ts'
import { authorName, machineOf, store, useAgentName, useGrant, useStore } from './store.ts'
import { noMessageBox } from './takes-message.ts'
import { failureText } from './failure.ts'
import { ageIn, clock, lineOf, plain } from './text.ts'
import { PHONE, useDesktop, useMediaQuery } from './viewport.ts'
import { useAgentBusy, worksNow } from './working.ts'
import { isWorking } from './activity.ts'
import { WaitLine } from './WaitRing.tsx'
import { WaitSection, WaitUnread } from './WaitSection.tsx'
import { pressable } from './pressable.ts'
import { useRan } from './message-age.ts'
import { fits } from './window-fits.ts'
import { every } from './seconds.ts'
import { inSentence } from './direction.ts'
import { hubNow } from './hub-clock.ts'
import { Led } from './Led.tsx'

// The third way. `false` leaves Interrupt and Queue.
export const FORK = true

// Where the line above the message box sits across a desktop's lane (send-way.css).
// 'lane': as wide as the box, the count at its right end, as on a phone. 'beside': the count
// straight after the text. 'capped': no wider than the box is in a 1440 window, from the box's left
// edge. 'centred': that width, in the middle of the lane.
export const ROW_PLACE: 'lane' | 'beside' | 'capped' | 'centred' = 'lane'

export type Way = 'interrupt' | Delivery

type WayInfo = { way: Way; label: string; icon: IconName; says: string; spoken?: string; off?: true }
const BUSY_WAYS: WayInfo[] = [
  { way: 'interrupt', label: 'Interrupt', icon: 'bolt', says: 'Stops the agent and reads it now' },
  { way: 'add', label: 'Add', icon: 'into', says: 'The agent reads it after this step', spoken: 'Send, for after this step' },
  { way: 'queue', label: 'Queue', icon: 'queue', says: 'Waits until this run ends', spoken: 'Send, queued until this run ends' },
  { way: 'fork', label: 'Fork', icon: 'branch', says: 'A new thread answers; this run goes on', spoken: 'Send to a fork' },
]
// With no run going: a plain send, and queue there but with nothing to wait behind.
const IDLE_WAYS: WayInfo[] = [
  { way: 'interrupt', label: 'Send', icon: 'send', says: 'Sends to the agent' },
  { way: 'add', label: 'Add', icon: 'into', says: 'Nothing to add to: the agent is not working', off: true },
  { way: 'queue', label: 'Queue', icon: 'queue', says: 'Nothing to wait behind: the agent is not working', off: true },
  { way: 'fork', label: 'Fork', icon: 'branch', says: 'A new thread takes it up', spoken: 'Send to a fork' },
]
/** adds: this thread's agent can be handed a message without being stopped. */
export const waysFor = (busy: boolean, adds: boolean) => (busy ? BUSY_WAYS : IDLE_WAYS).filter((w) => (w.way !== 'fork' || FORK) && (w.way !== 'add' || adds))

// What of the strip a session calls for, by this device's clock (a sleep is over once its time has
// passed). `working`: the thread's one live state (working.ts), which the line above the box says;
// the session's summary alone says busy only once the hub has recomputed and sent it, seconds after
// the line, so the ways to send read the same state as the line.
export function stripOf(state: HubState | null | undefined, session: SessionSummary | undefined, now = hubNow(), working = false) {
  if (!session || !threadTakesDelivery(state, session)) return null
  const busy = isWorking(session, working || (!session.activity && session.state === 'busy'))
  const asleep = sleepOf(session)
  const sleep = !busy && asleep && asleep.until > now ? asleep : null
  const queued = queuedOf(session)
  return { busy, sleep, queued }
}
/** The thread's agent is working and a send can be something other than an interrupt. */
export function useSendChoice(channelId: string) {
  const working = useAgentBusy(channelId)
  return useStore((d) => Boolean(stripOf(d.state, toldSession(d, channelId), hubNow(), working)?.busy))
}
/** The thread offers the choice, whether or not its agent works. */
export const useDeliveryOffered = (channelId: string) => useStore((d) => Boolean(stripOf(d.state, toldSession(d, channelId))))
// Ticks once a second while `on`.
function useSecond(on: boolean) {
  const [, tick] = useState(0)
  useEffect(() => {
    if (!on) return
    return every(1000, () => tick((n) => n + 1))
  }, [on])
}

// Room around the count inside the open container.
const PAD = 4
// Between the open container's top and the chat's header.
const ROOM_GAP = 8
// The least the open container is given on a phone: its head, one row, its foot and the count.
const LEAST = 232
// How many of a merged item's parts show before it is opened.
const PARTS_SHOWN = 3


// The line above the message box, where the working dots are: the caller's own text at its left
// as it always was, and the count of what waits at its right end. With no agent working, the same
// line holds the count or the sleep. With neither to say, the caller's own line (`otherwise`).
// Jobs and queued messages share the count, the panel and its motion.
/** The agent's sleep while it stands: not while it works, and gone when its time has passed. */
export function useSleep(channelId: string, busy: boolean) {
  const session = useStore((d) => toldSession(d, channelId))
  const sleep = stripOf(useStore((d) => d.state), session, hubNow(), busy)?.sleep ?? null
  useSecond(Boolean(sleep))
  return sleep
}
/** The same now, for what is made at a press (a menu). */
export const sleepNow = (channelId: string) => stripOf(store.data.state, store.data.sessions[channelId], hubNow(), worksNow(channelId))?.sleep ?? null
export function AsleepPart({ channelId, sleep }: { channelId: string; sleep: Sleep }) {
  const name = useAgentName(channelId) ?? 'The agent'
  // The reason takes the room the line has and is cut only at its end; where it is cut, or not
  // shown at all (a phone, a narrow chat), the whole of it is one hover, one focus or one tap away
  // (Tooltips; a tap asks for it where there is no hover).
  return <>
    <Wakes sleep={sleep} why tabIndex={0} onClick={(e) => { if (fits('(hover: none)')) explain(e.currentTarget) }} />
    <span className="visually-hidden">{name} is asleep</span>
  </>
}

// The count at the line's end, for the words at its start: what it says, and what a press on it opens.
const Count = createContext({ says: '', open: () => {} })
// Where the line has no room for all of it the words give way: the dots before them are their sign, and say them to a pointer
// (Tooltip.tsx). What still has none goes into a row above (send-way.css).
function giveWay(strip: HTMLElement) {
  const words = strip.firstElementChild as HTMLElement
  words.toggleAttribute('data-out', false)
  const out = ([...strip.children] as HTMLElement[]).some((one) => one.offsetTop + one.offsetHeight <= words.offsetTop)
  words.toggleAttribute('data-out', out)
  strip.previousElementSibling!.toggleAttribute('data-tip-wide', out)
}
/** The agent rests, its work goes on: a press opens what that is, as the count at the line's other end does. `ends`: what
 *  of it ends last, of all that says when. */
export function BackgroundWords({ sleep, ends }: { sleep: Sleep | null; ends: Ends | null }) {
  const time = useRef<HTMLSpanElement>(null), moon = useRef<HTMLSpanElement>(null)
  const timed = useKept(ends, time), wakes = useKept(sleep, moon)
  const { text } = useRan(timed?.from, timed?.to), { says, open } = useContext(Count)
  const [words] = useSlides<HTMLButtonElement>(`${text} ${wakes?.until} ${says}`, (strip) => strip.closest<HTMLElement>('.footer-line')!, giveWay)
  return <button ref={words} type="button" className="strip-open num run-words" onClick={open}>
    <strong><span>In the background</span></strong>
    {timed && <span ref={time} className="fades" data-gone={!ends || undefined}><RunTime {...timed} /></span>}
    {wakes && <span ref={moon} className="fades" data-gone={!sleep || undefined}><Wakes sleep={wakes} /></span>}
  </button>
}

export function SendStrip({ channelId, busy, children, jobs = [], onJump, onEdit }: { channelId: string; busy: boolean; children: ReactNode; jobs?: Job[]; onJump?: (messageId: string) => void; onEdit?: (messageId: string) => void }) {
  const session = useStore((d) => toldSession(d, channelId))
  const hub = useStore((d) => d.state)
  const strip = stripOf(hub, session, hubNow(), busy)
  const queue = useThreadQueue(channelId, threadTakesDelivery(hub, session))
  const root = useRef<HTMLDivElement>(null)
  const isPhone = useMediaQuery(PHONE)
  const count = queue?.total ?? strip?.queued ?? 0
  const running = jobs.filter(live)
  const beside = useStore((d) => backgroundOf(toldSession(d, channelId)))
  // What the list itself came to, for as long as nothing began or ended since.
  const [total, setTotal] = useState<{ n: number; of: string } | null>(null)
  const of = `${channelId} ${running.map((j) => j.id).join()} ${beside}`
  const tell = useCallback((n: number) => setTotal((was) => (was?.n === n && was.of === of ? was : { n, of })), [of])
  const n = total?.of === of ? total.n : runningCount(running, beside)
  const label = [n && `${n} running`, count && `${count} queued`].filter(Boolean).join(' · ')
  const said = useRef({ label, n, count })
  if (label) said.current = { label, n, count }
  const asOf = count > 0 && queue && !queue.vouched ? clock(new Date(queue.reportedAt).toISOString()) : null
  // The list opens as one container grown out of the count, upward, with the count inside it
  // (send-way.css, .wait-panel). `open` is where it is going, `shown` whether it is drawn: it stays
  // drawn while it closes, and a press while it moves turns it back from where it is.
  const [open, setOpen] = useState(false)
  const [shown, setShown] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  const lift = useRef<HTMLDivElement>(null)
  const grows = useRef<GrowsOut | null>(null)
  const counted = useRef<Shape | null>(null)
  const says = `${label} ${asOf}`
  const [countButton] = useSlides<HTMLButtonElement>(says)
  const tally = useFades(Boolean(label), countButton)
  const want = useRef(false)
  want.current = open
  // The ease of its height under way, if one is (below).
  const growth = useRef<{ anim: Animation; from: number; to: number } | null>(null)
  // Where the panel lies (its right edge on the box's, its bottom just under the count) and the
  // count's place in it, which is where it grows from and goes back to.
  const place = () => {
    const el = panel.current, over = lift.current, line = root.current, label = countButton.current
    if (!el || !over || !line || !label) return
    const footer = line.closest<HTMLElement>('.footer')
    const box = ((isPhone ? footer?.querySelector<HTMLElement>('.composer-box') : footer) ?? line).getBoundingClientRect()
    const s = placeInFoot(line), l = placeInFoot(label)
    // Never over the box: its bottom stops a pixel above it. Its edges are the box's, as every
    // layer docked above the box: never past them. (It was placed to leave room round the count;
    // where the count ends at the box's edge, as on a phone, that room put it 4pt past the box's
    // right edge and 4pt in from its left.) The count's room is inside it.
    const bottom = Math.min(l.bottom + PAD, box.top - 1)
    const width = isPhone ? box.width : Math.min(560, box.width)
    // Wherever the count sits on the line (ROW_PLACE), the container holds it: moved left, no
    // further than the box's own left edge, when the count is not at the line's right end.
    let right = box.right
    if (l.left - PAD < right - width) right = Math.max(box.left, l.left - PAD) + width
    right = Math.min(right, box.right)
    // The lift is the panel's actual box, not the short status strip.
    over.style.width = `${width}px`
    over.style.right = `${s.right - right}px`
    over.style.bottom = `${s.bottom - bottom}px`
    // A single phone list leaves half the chat visible. Several have the room up to the header.
    const pane = line.closest<HTMLElement>('.chat')
    if (pane) {
      const top = Math.max(0, pane.getBoundingClientRect().top)
      const header = pane.querySelector<HTMLElement>(':scope > .chat-header')
      // Where a keyboard lies over the page the box rises by a move: the room is the one it will have there.
      const foot = line.closest(FOOT)
      const rises = foot ? keyboardLift(line) + (parseFloat(getComputedStyle(foot).translate.split(' ')[1] ?? '') || 0) : 0
      const under = bottom - rises - (header ? header.getBoundingClientRect().bottom : top) - ROOM_GAP
      const several = el.querySelectorAll('.wait-section').length > 1
      const room = isPhone && !several ? Math.min(under, Math.max((box.top - top) / 2, LEAST)) : under
      el.style.setProperty('--wait-room', `max(0px, ${Math.floor(room)}px - var(--notice-room, 0px))`)
    }
    el.style.setProperty('--label-h', `${bottom - l.top + PAD}px`)
    const p = placeInFoot(over)
    counted.current = { left: Math.max(0, l.left - PAD - p.left), top: Math.max(0, l.top - PAD - p.top), right: Math.max(0, p.right - l.right - PAD) }
  }
  useLayoutEffect(() => {
    if (!shown || !lift.current) return
    const made = grows.current = new GrowsOut(lift.current)
    panel.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus({ preventScroll: true })
    return () => made.stop()
  }, [shown])
  // From where it stands to where it is wanted: before it is drawn there.
  useLayoutEffect(() => {
    const el = panel.current
    if (!el || !shown) return
    // A height easing when it is put away stays where it stands, so it shrinks from there.
    if (open) growth.current?.anim.play()
    else growth.current?.anim.pause()
    place()
    el.toggleAttribute('data-open', open)
    if (!counted.current) return
    const there = grows.current!.go(open, counted.current, motionAt(el, open ? '--wait-t' : '--wait-out-t', open ? '--wait-ease' : '--wait-out-ease'))
    if (open) return
    if (el.contains(document.activeElement)) countButton.current?.focus({ preventScroll: true })
    // Gone once it is back at the count; with no motion, at once.
    void there.then(() => setShown(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, shown])
  // What it holds changing while it is open (the rows merged into one, a row gone, a merged item's
  // parts opened) eases its height from where it stands to the new one on its own clock, its bottom
  // on the count: its top moved to the new height in one frame. A change is told before the frame
  // that would draw it (a mutation, after React's commit), so no frame shows the new height first.
  // An ease already under way to the same height keeps its clock. While it goes back into the count
  // the ease is held where it stands, as one under way is when it is put away: the panel shrinks
  // from there (its height had jumped to the new one), and goes on to the new height if it reopens.
  useEffect(() => {
    const el = panel.current
    if (!shown || !el) return
    let rest = el.getBoundingClientRect().height
    const run = (from: number, to: number, at: number) => {
      const { ms, ease } = motionAt(el, '--wait-t', '--wait-ease')
      if (!ms) return null
      // Rows travel with the panel as it resizes. Over a long distance the
      // opening curve throws them several lines in the very first frame.
      const easing = Math.abs(to - from) > 56 ? 'ease-out' : ease
      const anim = el.animate({ height: [`${from}px`, `${to}px`] }, { duration: ms, easing })
      anim.currentTime = at
      anim.onfinish = () => { if (growth.current?.anim === anim) growth.current = null }
      return { anim, from, to }
    }
    // A part on its way open or folded gives the panel each frame's height itself.
    const folds = () => el.getAnimations({ subtree: true }).some((a) => a instanceof CSSTransition && a.transitionProperty === 'grid-template-rows')
    const follow = new ResizeObserver(() => { if (!growth.current) rest = el.getBoundingClientRect().height })
    const ease = () => {
      if (folds()) return
      const was = growth.current
      const at = el.getBoundingClientRect().height
      const time = Number(was?.anim.currentTime ?? 0)
      // Its height with nothing held: what it now holds asks for.
      was?.anim.cancel()
      const to = el.getBoundingClientRect().height
      const from = was ? at : rest
      rest = to
      growth.current = was && Math.abs(to - was.to) < 0.5 ? run(was.from, was.to, time) : Math.abs(to - from) < 0.5 ? null : run(from, to, 0)
      if (!want.current) growth.current?.anim.pause()
    }
    const watch = new MutationObserver(ease)
    watch.observe(el, { childList: true, subtree: true, characterData: true })
    follow.observe(el)
    // Told of the panel's own height once a picture, before the list in it has the room at its foot that holds what was pressed
    // (scroll-anchor.ts), and it is drawn with that. What stands deeper is told again in the same picture.
    follow.observe(el.querySelector('.wait-sections') ?? el)
    return () => {
      watch.disconnect()
      follow.disconnect()
      growth.current?.anim.cancel()
      growth.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown])
  // Its room and its edges follow the chat and the box while it is there (a turned phone, the
  // keyboard, a window resized, a taller box).
  useEffect(() => {
    const line = root.current
    const pane = line?.closest('.chat'), footer = line?.closest('.footer')
    if (!shown || !pane || !footer) return
    const observer = new ResizeObserver(() => place())
    observer.observe(pane)
    observer.observe(footer)
    // Overlay keyboard movement translates the footer without resizing it.
    const history = pane.querySelector(':scope > .chat-history')
    if (history) observer.observe(history)
    window.addEventListener(KEYBOARD_EVENT, place)
    return () => { observer.disconnect(); window.removeEventListener(KEYBOARD_EVENT, place) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, isPhone])
  const toggle = () => { if (open) setOpen(false); else { setOpen(true); setShown(true) } }
  useLayer(open, () => setOpen(false))
  // A press anywhere else puts it away, as a menu.
  useEffect(() => {
    if (!open) return
    // A row's menu (HoldRow) is drawn over the whole screen, out of the panel: a press on it is the panel's.
    const away = (e: PointerEvent) => { if (e.target instanceof Node && !panel.current?.contains(e.target) && !countButton.current?.contains(e.target) && !(e.target as Element).closest?.('.strip-open') && !onLayer(e.target)) setOpen(false) }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [open])
  useLayoutEffect(() => {
    if (!label && shown) { setOpen(false); setShown(false) }
    else if (shown) place()
  }, [label, shown])
  if (!children && !tally) return null
  const jump = onJump && ((id: string) => { setOpen(false); onJump(id) })
  return (
    <>
      <div ref={root} className={tally || strip?.sleep ? 'footer-line send-strip' : 'footer-line'} data-state={strip?.busy ? 'busy' : strip?.sleep ? 'asleep' : 'idle'} data-queued={count > 0 || undefined}>
        <Count.Provider value={{ says, open: toggle }}>{children}</Count.Provider>
        <span className="strip-gap" />
        {tally && (
          <button ref={countButton} type="button" className="strip-count num fades" data-gone={!label || undefined} inert={!label} aria-label={said.current.label} aria-expanded={open} aria-controls={shown ? `wait-${channelId}` : undefined} onClick={toggle}>
            <span className="strip-arrow"><Icon name="down" size={14} /></span>
            {said.current.n > 0 && <Tally of="running" n={said.current.n} />}
            {said.current.count > 0 && <Tally of="queued" n={said.current.count} />}
            {asOf && <span className="strip-asof">as of {asOf}</span>}
          </button>
        )}
        {shown && (
          <div ref={lift} className="wait-lift">
            <div className="wait-shadow" aria-hidden="true" />
            <div className="wait-cut"><div className="wait-cut"><div className="wait-cut"><div className="wait-cut wait-rim">
            <div ref={panel} id={`wait-${channelId}`} className="wait-panel" {...liveRows} data-phone={isPhone || undefined} role="dialog" aria-label={count ? 'Prompt queue' : 'Running'}>
              <div className="wait-body">
                <WaitLists channelId={channelId} jobs={running} waiting={count > 0} phone={isPhone} onTotal={tell} onSections={place} onJump={jump} onEdit={onEdit && (id => { setOpen(false); onEdit(id) })} />
              </div>
            </div>
            </div></div></div></div>
          </div>
        )}
      </div>
    </>
  )
}

type RowNote = { kind: 'waiting' | 'failed' | 'started'; text: string; item: QueueItem; index: number }
const DONE: Record<QueueAction, string> = { remove: 'removed', first: 'moved', retry: 'sent again' }
// How long "Already started" stays on a row that has in fact left the queue.
const STARTED_MS = 4000
// How long an action that was not done says so.
const ACTION_FAILED_MS = 5000

/** All the panel holds, in one list that scrolls as one. */
function WaitLists({ channelId, jobs, waiting, phone, onTotal, onSections, onJump, onEdit }: { channelId: string; jobs: Job[]; waiting: boolean; phone: boolean; /** How many run, once told which shells report to a job. */ onTotal: (total: number) => void; /** One came or went. */ onSections: () => void; onJump?: (messageId: string) => void; onEdit?: (messageId: string) => void }) {
  const work = useWork(channelId, jobs, onJump)
  const known = [waiting, work.jobs.length, work.subagents.length, work.shells.length].filter(Boolean).length
  const pending = !work.told && (work.failed || work.unknown > 0 || !known)
  const sections = known + Number(pending)
  const alone = sections === 1
  useEffect(() => { if (work.told) onTotal(work.total) }, [work.told, work.total, onTotal])
  const gone = useHubGone()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(onSections, [sections])
  return (
    <div className="wait-view">
      <div className="wait-sections" data-autofocus tabIndex={-1}>
        {waiting && <QueueList channelId={channelId} alone={alone} onJump={onJump} phone={phone} onEdit={onEdit} />}
        {work.jobs.length > 0 && <WaitSection list="jobs" title="Jobs" total={work.jobs.length} alone={alone} className="waiting-jobs"
          trouble={work.stalled ? { text: `${work.stalled} stalled`, tone: 'warn' } : undefined}><div className="queue-rows">{work.jobs}</div></WaitSection>}
        {work.subagents.length > 0 && <WaitSection list="subagents" title="Subagents" total={work.subagents.length} alone={alone} className="waiting-subagents"><div className="queue-rows">{work.subagents}</div></WaitSection>}
        {work.shells.length > 0 && <WaitSection list="shells" title="Background shells" total={work.shells.length} alone={alone} className="waiting-shells"><div className="queue-rows">{work.shells}</div></WaitSection>}
        {pending && (work.failed && !gone ? <div className="wait-section wait-pending wait-failed"><NotLoaded line retry={work.again}>The machine did not say what runs.</NotLoaded></div>
          : <WaitUnread label="Loading what runs">{alone && <WorkUnread rows={Math.min(8, Math.max(1, work.unknown))} />}</WaitUnread>)}
      </div>
    </div>
  )
}

function QueueList({ channelId, alone, onJump, onEdit, phone }: { channelId: string; alone: boolean; onJump?: (messageId: string) => void; onEdit?: (messageId: string) => void; phone: boolean }) {
  const queue = useThreadQueue(channelId, true)
  const desktop = useDesktop()
  const grant = useGrant(channelId)
  const pending = useStore(d => Boolean(d.pendingAccess))
  const messages = useStore((d) => d.messages[channelId]?.list)
  const me = useStore((d) => d.state?.me.id)
  const bots = useStore((d) => d.state?.machine_bots)
  const machine = useStore((d) => machineOf(d.state, store.channel(channelId)))
  const [notes, setNotes] = useState<Record<string, RowNote>>({})
  // Items the bot said were no longer there: they leave quietly, before its next report does.
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set())
  const timers = useRef(new Set<number>())
  useEffect(() => () => { for (const id of timers.current) window.clearTimeout(id) }, [])
  const note = (id: string, next: RowNote | null, forMs?: number) => {
    setNotes((all) => {
      const { [id]: _, ...rest } = all
      return next ? { ...rest, [id]: next } : rest
    })
    if (forMs) timers.current.add(window.setTimeout(() => note(id, null), forMs))
  }
  const items = (queue?.items ?? []).filter((i) => !gone.has(i.id))
  // The list holds the first items only; the rest are counted.
  const more = queue ? queue.total - queue.items.length : 0
  // A row whose item has left while it still has something to say stays where it was.
  const rows = [...items]
  for (const n of Object.values(notes)) if (n.kind === 'started' && !rows.some((i) => i.id === n.item.id)) rows.splice(Math.min(n.index, rows.length), 0, n.item)
  const stale = queue && !queue.vouched ? `Last reported ${clock(new Date(queue.reportedAt).toISOString())}. ${queue.why === 'restarted' ? 'The agent runner restarted.' : queue.why && machine ? `${awayLine(machine)}.` : 'The machine is not reporting now.'}` : null

  // Every action goes through queueAct with the item's id; the row says what came back.
  const act = async (item: QueueItem, action: QueueAction, { back, revision = queue?.revision }: { back?: () => void; revision?: string } = {}) => {
    const index = items.indexOf(item)
    // Off while the list is not vouched for: a press says why, on its row.
    if (stale) return void note(item.id, { kind: 'failed', text: `Not now. ${stale}`, item, index }, ACTION_FAILED_MS)
    if (notes[item.id]) return
    note(item.id, { kind: 'waiting', text: 'Waiting for the agent', item, index })
    try {
      const result = await queueAct(channelId, item.id, action, revision)
      if (result === 'done') {
        note(item.id, null)
        if (back) store.notice('Removed from the queue', { label: 'Undo', run: back }, { chat: channelId, here: true })
      }
      else if (result === 'started') note(item.id, { kind: 'started', text: `Already started: it could not be ${DONE[action]}`, item, index }, STARTED_MS)
      else if (result === 'gone') {
        note(item.id, null)
        setGone((all) => new Set(all).add(item.id))
        void rereadQueue(channelId)
      } else if (result === 'changed') {
        note(item.id, { kind: 'failed', text: 'Could not: the list changed', item, index }, ACTION_FAILED_MS)
        void rereadQueue(channelId)
      } else note(item.id, { kind: 'failed', text: "The agent didn't answer. Try again.", item, index }, ACTION_FAILED_MS)
    } catch (e) {
      note(item.id, { kind: 'failed', text: failureText(e, 'Not done. Try again.'), item, index }, ACTION_FAILED_MS)
    }
  }

  // Taking out a message he wrote with nothing but words gives those back to his box. Anything else has no way back, and asks first.
  const [asks, setAsks] = useState<{ item: QueueItem; revision: string | undefined } | null>(null)
  const wordsBack = (item: QueueItem) => {
    const m = item.messageId && !item.parts?.length ? messages?.find((m) => m.id === item.messageId) : undefined
    if (!m?.content || m.author.id !== me || m.local || m.pending || m.attachments.length || m.sticker_items?.length || m.message_snapshots?.length) return
    const mine = store.viewerGuard(), reply = m.message_reference?.message_id
    return () => {
      if (!mine()) return
      if (reply && !replyIn(channelId)) setReply(channelId, { id: reply, ping: true })
      wordsInto(channelId, m.content)
    }
  }
  const takeOut = (item: QueueItem) => {
    const back = wordsBack(item)
    if (back || stale || notes[item.id]) void act(item, 'remove', { back })
    else setAsks({ item, revision: queue?.revision })
  }

  // `by`: the person whose words or press it is.
  const told = (item: QueueItem): { who?: string; label?: string; text: string | null; person: boolean; fork: boolean; by?: string } => {
    const message = item.messageId ? messages?.find((m) => m.id === item.messageId) : undefined
    if (item.messageId) {
      // Not loaded on this device: the hub sends the message's author and text with the item.
      if (!message) return item.from && item.text !== undefined ? { who: item.from?.userId === me ? 'You' : queueName(item.from) ?? 'Message', label: item.from?.kind === 'agent' ? 'agent' : undefined, text: plain(item.text) || 'Attachment', person: item.from?.kind !== 'agent', fork: false, by: item.from?.userId } : { who: 'Message', text: null, person: true, fork: false }
      const mine = message.author.id === me
      return { who: mine ? 'You' : message.author.writer ? queueName({ kind: 'agent', name: '', writer: message.author.writer })! : authorName(bots, message.author, machine), label: message.author.bot ? 'agent' : undefined, text: plain(message.content) || 'Attachment', person: !message.author.bot, fork: deliveryOf(message) === 'fork', ...(!message.author.bot && !message.author.writer && { by: message.author.id }) }
    }
    const from = item.from
    const who = !from ? 'Unknown sender' : from.kind === 'routine' ? `Routine: ${inSentence(from.name)}` : queueName(from)
    // A merged item says what it holds; its parts are listed under it.
    if (item.parts?.length) return { who, label: 'merged', text: `${item.parts.length} messages as one`, person: from?.kind === 'person', fork: false, by: from?.userId }
    return { who, label: from?.kind === 'agent' ? 'agent' : from?.kind === 'button' ? 'button' : undefined, text: plain(item.text ?? ''), person: from?.kind === 'person', fork: false, by: from?.userId }
  }
  // Merging: what waits now into one message, or by themselves from now on. The list says what
  // came of it (the merged items leave as delivered, one new item takes their place); until then
  // the head says it waits for the agent, and what went wrong if it did.
  const [merging, setMerging] = useState<{ what: QueueMerge; failed?: string } | null>(null)
  const merge = async (what: QueueMerge) => {
    if (stale || (merging && !merging.failed) || (what === 'all' && !take.can)) return
    setMerging({ what })
    const failed = (text: string) => {
      setMerging({ what, failed: text })
      timers.current.add(window.setTimeout(() => setMerging((m) => (m?.failed === text ? null : m)), ACTION_FAILED_MS))
    }
    try {
      const result = await queueMerge(channelId, what, queue?.revision)
      if (result === 'done') {
        setMerging(null)
        void rereadQueue(channelId)
      } else if (result === 'changed' || result === 'gone') {
        failed('Could not: the list changed')
        void rereadQueue(channelId)
      } else if (result === 'started') failed('Already started: nothing was merged')
      else failed("The agent didn't answer. Try again.")
    } catch (e) {
      failed(failureText(e, 'Not done. Try again.'))
    }
  }
  // A press on the switch while it is off: its reason is shown again, so the press is answered.
  const [blockedAt, setBlockedAt] = useState(0)
  const mergeAuto = queue?.mergeAuto ?? null
  const switching = merging && merging.what !== 'all' ? merging : null

  const all = rows.map((item) => ({ item, ...told(item) }))
  // What Merge takes, said before the press: what the agent's bot folds into one (docs/agent-queues.md). Not what never
  // reached it (not delivered), what is on its way to a fork or what has already started, and only neighbours of one
  // person: two people's words are never one message. Counted from the items listed here; past the first fifty the list
  // only has a number, so the count is then a least. Nothing can go as one: no button. So too where they merge by
  // themselves, as the bot has done it by then, and pressed for what it left apart it does nothing.
  const take = (() => {
    let undelivered = 0, fork = 0, added = 0
    const groups: Array<{ by?: string; n: number }> = []
    for (const r of all) {
      if (!items.includes(r.item) || notes[r.item.id]?.kind === 'started') continue
      if (r.item.undelivered) undelivered++
      else if (r.fork) fork++
      else if (r.item.add) added++
      else {
        const last = groups.at(-1)
        if (last && !(r.by && last.by && r.by !== last.by)) Object.assign(last, { by: last.by ?? r.by, n: last.n + 1 })
        else groups.push({ by: r.by, n: 1 })
      }
    }
    const go = groups.reduce((sum, g, i) => sum + (g.n > 1 || (more > 0 && i === groups.length - 1) ? g.n : 0), 0)
    const out = [added > 0 && `${added} going after this step`, undelivered > 0 && `${undelivered} not delivered`, fork > 0 && `${fork} going to a fork`].filter(Boolean).join(', ')
    const leftOut = out ? ` Left out: ${out}.` : ''
    const offered = !mergeAuto && go > 0
    const says = !offered || stale ? null
      : more > 0 ? `At least ${go} will go as one. ${more} more are not listed here.${leftOut}`
      : out ? `${go} will go as one.${leftOut}`
      : null
    return { go, offered, can: offered && !stale, says, label: stale ? 'Merge' : `Merge ${go}${more > 0 ? '+' : ''}`, why: stale ? `Can't merge now. ${stale}` : null }
  })()
  // His rows come first; the first row that is not a person's opens the rest.
  const firstOther = all.findIndex((r) => !r.person)
  const divider = firstOther > 0 ? firstOther : -1
  // Added messages are read before the queue, in the order he sent them: none of the two moves past the other.
  const firstQueued = all.findIndex((r) => !r.item.add)
  const undelivered = items.filter((i) => i.undelivered).length

  return (
    <WaitSection list="queue" title="Prompt queue" total={items.length + more} alone={alone} className="queue-list"
      trouble={undelivered ? { text: `${undelivered} not delivered`, tone: 'bad' } : undefined}
      // A press on Merge waits for the agent, and says what went wrong, here in the title's
      // place: a line added under the head grew the panel and moved its rows in one frame.
      says={merging?.what === 'all' && <span className={`queue-merge-note${merging.failed ? ' failed' : ''}`} role="status">{merging.failed ?? <WaitLine>Merging, waiting for the agent</WaitLine>}</span> || undefined}
      aside={take.offered && (
        <button type="button" className="button success queue-merge num" aria-disabled={!take.can || (merging && !merging.failed) || undefined} aria-description={take.why ?? undefined} onClick={() => void merge('all')} title={take.why ?? `Merge ${take.go} waiting messages into one, sent as one turn`}>
          {take.label}
        </button>
      )}>
      {asks && <Confirm icon="trash" danger title="Delete from queue?" action="Delete" onClose={() => setAsks(null)} onConfirm={() => void act(asks.item, 'remove', { revision: asks.revision })} />}
      {take.says && <div className="queue-merge-says num" role="status">{take.says}</div>}
      {stale && <div className="queue-stale num" role="status">{stale}</div>}
      {rows.length === 0 && <div className="queue-empty">Nothing is waiting.</div>}
      <ol className="queue-rows" {...liveRows}>
        {all.map(({ item, who, label, text, fork }, i) => {
          const n = notes[item.id]
          const gone = n?.kind === 'started'
          const why = stale ?? undefined
          const off = Boolean(stale || n)
          const jump = item.messageId && onJump ? () => onJump(item.messageId!) : undefined
          const source = item.messageId && messages?.find(m => m.id === item.messageId)
          const edit = source && onEdit && !item.parts?.length && source.author.id === me && source.content && !source.local && !source.pending
            ? () => onEdit(source.id) : undefined
          // On touch, in the menu a hold on the row opens. off: as on a desktop row, a press is answered
          // on the row (why not now) and nothing is sent. held: nothing can be pressed while access is checked again.
          const movable = !item.add && i > firstQueued
          const extra = item.undelivered ? 'retry' : movable ? 'first' : undefined
          const held: RowAction[] = gone ? [] : [
            ...(extra ? [{ id: extra, label: extra === 'first' ? 'Move First' : 'Retry', icon: extra === 'first' ? 'moveFirst' as const : 'retry' as const, tone: 'accent' as const, why, disabled: pending, run: () => void act(item, extra) }] : []),
            ...(edit ? [{ id: 'edit', label: 'Edit', icon: 'pencil' as const, quick: true as const, disabled: off || pending, run: edit }] : []),
            { id: 'remove', label: 'Delete', icon: 'trash', tone: 'destructive', quick: true, why, disabled: pending, ...(!off && { confirm: { title: 'Delete from queue?', label: 'Delete' } }), run: () => void act(item, 'remove') },
          ]
          const actions = !gone && desktop && (
            <span className="queue-actions" data-row-action="">
              {item.undelivered
                ? <button type="button" className="icon-button" aria-label="Retry" title={why ?? 'Retry'} aria-disabled={off || undefined} onClick={() => void act(item, 'retry')}><Icon name="retry" /></button>
                : movable && <button type="button" className="icon-button" aria-label="Move first" title={why ?? 'Move first'} aria-disabled={off || undefined} onClick={() => void act(item, 'first')}><Icon name="moveFirst" /></button>}
              <button type="button" className="icon-button danger" aria-label="Remove" title={why ?? 'Remove'} aria-disabled={off || undefined} onClick={() => takeOut(item)}><Icon name="trash" /></button>
            </span>
          )
          const main = (
                    <div className="queue-main" {...(jump && { title: 'Jump to this message', ...pressable(jump) })}>
                      <span className="queue-line">
                        <span className="queue-who" dir="auto">{item.from?.kind === 'routine' && !item.messageId ? <Led lead="Routine: " text={item.from.name} /> : who}</span>
                        {label && <span className="queue-label">{label}</span>}
                        {fork && <span className="queue-label">fork</span>}
                        {item.add && <span className="queue-label">after this step</span>}
                        {phone && <span className="queue-ago num">{ageIn(hubNow() - item.queuedAt)}</span>}
                        {text === null ? <LoadingMark size={16} label="Loading this message" /> : <span className="queue-text" dir="auto">{lineOf(text)}</span>}
                        {!phone && <span className="queue-ago num">{ageIn(hubNow() - item.queuedAt)}</span>}
                      </span>
                      {item.undelivered && !n && <span className="queue-why">Not delivered: {item.undelivered}</span>}
                      {n && <span className="queue-note" role="status">{n.kind === 'waiting' ? <WaitLine>{n.text}</WaitLine> : n.text}</span>}
                    </div>
          )
          return (
            <li key={item.id} className="queue-item">
              {i === divider && <div className="queue-divider" role="presentation"><span>From agents · after yours</span></div>}
              <TextRow says={() => (item.parts?.length ? wordsIn(item.parts.map((part) => part.text ?? '').filter(Boolean).join('\n\n')) : item.messageId ? wholeWords(channelId, item.messageId, plain(item.text ?? '')) : wordsIn(item.text))}
                className="queue-row" data-undelivered={item.undelivered ? '' : undefined} data-note={n?.kind}>
                <span className="queue-pos num" aria-hidden="true">{i + 1}</span>
                <div className="queue-cell">
                  {/* The report can reuse an item id or move it to another slot.
                      Don't let an open menu silently take the new revision. What it offers now
                      (a check under way, a report gone stale) it reads from `held`. */}
                  {desktop ? <div className="queue-top">{main}{actions}</div>
                    : <HoldRow key={JSON.stringify([channelId, me, grant, queue?.revision, i, item])} card className="queue-top" label={`queued message ${i + 1} from ${who}`} title="Queued message" actions={held}>{main}</HoldRow>}
                  {item.parts && item.parts.length > 0 && <QueueParts parts={item.parts} me={me} />}
                </div>
              </TextRow>
            </li>
          )
        })}
      </ol>
      {more > 0 && <div className="queue-more num">and {more} more</div>}
      {mergeAuto !== null && (
        <div className="queue-auto">
          <span className="queue-auto-text">
            <span className="queue-auto-label">Merge by themselves</span>
            {/* Off while the list is not vouched for: the row says why, where the switch is. */}
            {/* A press waits for the agent, and says what went wrong, here under the switch, in its
                line's place: a line added under the head grew the panel and moved its rows in one frame. */}
            {switching
              ? <span className={`queue-auto-sub${switching.failed ? ' failed' : ''}`} role="status">{switching.failed ?? <WaitLine>Waiting for the agent</WaitLine>}</span>
              : <span className={`queue-auto-sub${stale && blockedAt ? ' flash' : ''}`} key={blockedAt}>{stale ? `Can't change now. ${stale}` : 'Messages that wait go to the agent as one'}</span>}
          </span>
          <Switch label="Merge by themselves" checked={merging?.what === 'auto-on' && !merging.failed ? true : merging?.what === 'auto-off' && !merging.failed ? false : mergeAuto} disabled={Boolean(stale) || Boolean(merging && !merging.failed)} why={stale ? `Can't change now. ${stale}` : merging && !merging.failed ? 'Waiting for the agent' : null} onBlocked={() => setBlockedAt(hubNow())} onChange={(on) => void merge(on ? 'auto-on' : 'auto-off')} />
        </div>
      )}
    </WaitSection>
  )
}

// A merged item's parts, under its head row and as wide as the row: who, when and what, one line
// each. The first three; the rest open from "N more" and fold back. (A fold that would hide one
// line takes the line it saves, so four show as four.)
function QueueParts({ parts, me }: { parts: QueuePart[]; me: string | undefined }) {
  const [open, setOpen] = useState(false)
  const folds = parts.length > PARTS_SHOWN + 1
  const shown = folds && !open ? parts.slice(0, PARTS_SHOWN) : parts
  return (
    <div className="queue-parts-box">
      <ol className="queue-parts" aria-label="Merged from">
        {shown.map((part) => (
          <li key={part.id} className="queue-part">
            <span className="queue-who" dir="auto">{part.from?.userId === me ? 'You' : (queueName(part.from) ?? 'Message')}</span>
            <span className="queue-ago num">{clock(new Date(part.queuedAt).toISOString())}</span>
            <span className="queue-text" dir="auto">{lineOf(plain(part.text ?? '') || 'Attachment')}</span>
          </li>
        ))}
      </ol>
      {folds && (
        <button type="button" className="queue-parts-more num" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Show fewer' : `${parts.length - PARTS_SHOWN} more`}
          <Icon name="down" size={14} />
        </button>
      )}
    </div>
  )
}

// After the timestamp of a message sent to wait, or to a fork: where it stands.
export function QueueTag({ message }: { message: Message }) {
  const on = useStore((d) => deliveryOffered(d.state))
  const mark = queueMark(message, useThreadQueue(message.channel_id, on)), again = useSentAgain(message, mark?.kind === 'dropped')
  if (!mark || deliveryOf(message) === 'add') return null
  if (again) return <span className="queue-tag">Sent again</span>
  switch (mark.kind) {
    case 'queued': return <span className="queue-tag"><Icon name="queue" size={12} />Queued</span>
    case 'starting': return <span className="queue-tag"><Icon name="branch" size={12} />Starting a fork</span>
    case 'fork': return <button type="button" className="queue-tag link" onClick={() => sessionActions.openThread?.(mark.thread)}><Icon name="branch" size={12} />Fork</button>
    case 'merged': return <span className="queue-tag"><Icon name="queue" size={12} />Merged</span>
    case 'removed': return <span className="queue-tag">Removed from the queue</span>
    case 'unknown': return <span className="queue-tag">Not known whether this ran</span>
    case 'undelivered': return <span className="queue-tag bad">Not delivered: {mark.reason}</span>
    case 'dropped': return <span className="queue-tag bad">Not run: the queue was lost in a restart{' '}<SendAgainButton message={message} /></span>
  }
}

/** After "Received by" under an added message (Chat.tsx, InboxState): where it stands until the agent has read it. */
export function AddedState({ message }: { message: Message }) {
  const mark = queueMark(message, useThreadQueue(message.channel_id, true)), again = useSentAgain(message, mark?.kind === 'dropped')
  if (again) return <>, sent again</>
  switch (mark?.kind) {
    case 'queued': return <>, waits for this step to end</>
    case 'removed': return <>, removed before it was read</>
    case 'unknown': return <>, not known whether it was read</>
    case 'undelivered': return <>, not delivered: {mark.reason}</>
    case 'dropped': return <>, lost in a restart before it was read <SendAgainButton message={message} /></>
    default: return null
  }
}
/** Whether he sent these words here once more since, on any of his devices: what was lost is made good. */
export const useSentAgain = (message: Message, lost: boolean) => useStore((d) => {
  if (!lost) return false
  const words = message.content.trim()
  return words !== '' && d.messages[message.channel_id]?.list.some((m) => m.id !== message.id && m.author.id === message.author.id && Date.parse(m.timestamp) > Date.parse(message.timestamp) && m.content.trim() === words) === true
})
/** Puts its words back in the message box, or null where the chat takes no message. */
export const useSendAgain = (message: Message) => {
  const closed = useStore(() => { const chat = store.channel(message.channel_id); return !chat || Boolean(noMessageBox(chat)) })
  return closed ? null : () => void window.dispatchEvent(new CustomEvent(SEND_AGAIN, { detail: { thread: message.channel_id, text: message.content } }))
}
export const SendAgainButton = ({ message }: { message: Message }) => {
  const send = useSendAgain(message)
  return send && <button type="button" className="queue-again" onClick={send}>Send again</button>
}
// "Send again" puts a message's text back in its thread's message box; it never sends by itself.
export const SEND_AGAIN = 'vocorum:send-again'
export type SendAgain = { thread: string; text: string }
