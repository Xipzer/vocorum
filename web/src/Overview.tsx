// The rows of Agents: every session across machines that needs the owner, failed, is running, or finished since he
// last looked. Derived on the hub with no model; buttons are mirrored only when it is safe to answer from a summary.

import { Running } from './Running.tsx'
import { BackgroundSign } from './BackgroundSign.tsx'
import { backgroundOf, inBackground, shownState } from './background.ts'
import { HoldRow } from './HoldRow.tsx'
import { useDesktop } from './viewport.ts'
import { runKey } from './run-actions.tsx'
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { PanelNotice } from './notices.tsx'
import { useOffer } from './offer.ts'
import { api, type SessionSummary } from './api.ts'
import { Icon, type IconName } from './icons.tsx'
import { agentless, NoAgents } from './ConnectComputer.tsx'
import { Empty } from './Empty.tsx'
import { extensions } from './extensions.tsx'
import { useStable } from './stable.ts'
import { useStill } from './StillRows.tsx'
import { STATE_WORDS } from './state-words.ts'
import { StateDot } from './Unheard.tsx'
import { byId, nameVersion, snowflakeGt, store, useMachineName, useStore } from './store.ts'
import { failureText } from './failure.ts'
import { useNeeds } from './inbox-alerts.ts'
import { formAsks, formThread } from './open-forms.ts'
import { NotLoaded } from './NotLoaded.tsx'
import { awayLine, noneWhileAway } from './computer-away.ts'
import { readFleetAgain, useFleet, useFleetFailed, useSessionsRead } from './fleet.ts'
import { useAwaySaid } from './hub-away.ts'
import { Outlines } from './Outlines.tsx'
import { dismissForm } from './workspace-items.ts'
import type { OpenForm } from '../../src/form-types.ts'
import { useMessageAge } from './message-age.ts'
import { keepRunClock, sampledEnds } from './run-clock.ts'
import { drawn } from './perf.ts'
import { ageIn, plain } from './text.ts'
import { failureLine } from './retrying.ts'
import { pressControl } from './press.ts'
import { PressesWaiting } from './Waits.tsx'
import { ANSWER_AFTER, Waits } from './WaitRing.tsx'
import { RunTime, Tally } from './Tally.tsx'
import { directionOf, sideBySide } from './direction.ts'
import { Leads } from './Led.tsx'

export const STYLE: Record<number, string> = { 1: ' primary', 3: ' success', 4: ' danger' }

// Old dismissals stored just `since`. Distinguish a new question even if it
// arrives in the same millisecond, and keep the badge live with the panel closed.
let dismissed: Record<string, string> = JSON.parse(localStorage.getItem('dismissed') ?? '{}')
const listeners = new Set<() => void>()
const subscribe = (notify: () => void) => { listeners.add(notify); return () => { listeners.delete(notify) } }
const requestKey = (s: SessionSummary) => s.state === 'waiting' && s.ask ? `${s.since}:${s.ask.messageId}` : s.since
const visible = (s: SessionSummary) => dismissed[s.id] !== s.since && dismissed[s.id] !== requestKey(s)
/** Finished, not opened since, and not dismissed. */
export const isUnopened = (s: SessionSummary, seen: Record<string, string>) => s.state === 'done' && visible(s) && snowflakeGt(s.lastMessageId, seen[s.id])
const keep = (next: Record<string, string>) => {
  dismissed = next
  for (const notify of listeners) notify()
  try { localStorage.setItem('dismissed', JSON.stringify(dismissed)) } catch { /* Keep it dismissed in this window. */ }
}
// What a dismissal changed, so Undo puts back exactly that: the row's earlier dismissal (if any) and,
// for a finished run, its read position here and on every device (as the Mentions page's Undo).
type Dismissal = { id: string; before?: string; key: string; seen?: { at: string | undefined } }
function dismiss(session: SessionSummary): Dismissal {
  const seenBefore = store.data.seen[session.id]
  if (session.state === 'done') store.markSeen(session.id)
  const done: Dismissal = { id: session.id, before: dismissed[session.id], key: requestKey(session) }
  if (store.data.seen[session.id] !== seenBefore) done.seen = { at: seenBefore }
  keep({ ...dismissed, [session.id]: done.key })
  return done
}
function undismiss(done: Dismissal) {
  // A later dismissal of the same row (a newer question dismissed since) is not this one's to undo.
  if (dismissed[done.id] === done.key) {
    const { [done.id]: _, ...rest } = dismissed
    keep(done.before === undefined ? rest : { ...rest, [done.id]: done.before })
  }
  if (done.seen) store.restoreSeen(done.id, done.seen.at)
}

// What needs him: waits, forms and failed runs, and the runs he dismissed. Every count of them is one of these,
// so a number never says more than the rows under it.
export function useNeedsYou() {
  const needs = useNeeds()
  const hidden = useSyncExternalStore(subscribe, () => dismissed)
  return useMemo(() => {
    const waiting: SessionSummary[] = [], failed: SessionSummary[] = [], dismissed: SessionSummary[] = [], forms: OpenForm[] = []
    for (const need of needs) switch (need.kind) {
      case 'form': forms.push(need.form); break
      case 'session': (!visible(need.session) ? dismissed : need.session.state === 'waiting' ? waiting : failed).push(need.session); break
      default: need satisfies never
    }
    return { waiting: waiting.sort((a, b) => a.since.localeCompare(b.since)), failed, dismissed, forms }
  }, [needs, hidden])
}
/** One row of Waiting: a thread, with its agent's question, the forms he has not sent, or both. */
type Wait = { id: string; at: string; session?: SessionSummary; forms: OpenForm[] }
const NO_FORMS: OpenForm[] = []
// Every row of Waiting, oldest first; each count of them is `rows.length`, so a thread is never counted twice.
// `keys` names each wait: the same thread waiting again later, or a form's new version, is a new one.
const byAge = (rows: Wait[]) => rows.sort((a, b) => a.at.localeCompare(b.at))
export function useWaits() {
  const { waiting: sessions, forms } = useNeedsYou()
  return useMemo(() => {
    const rows = new Map<string, Wait>(sessions.map(s => [s.id, { id: s.id, at: s.since, session: s, forms: NO_FORMS }]))
    for (const form of forms) {
      const row = rows.get(form.thread_id)
      rows.set(form.thread_id, row ? { ...row, at: row.at < form.at ? row.at : form.at, forms: [...row.forms, form] } : { id: form.thread_id, at: form.at, forms: [form] })
    }
    return {
      rows: byAge([...rows.values()]),
      keys: [...sessions.map(s => `${s.id}\n${s.since}`), ...forms.map(f => `${f.thread_id}\n${f.id}@${f.v}`)],
    }
  }, [sessions, forms])
}
// Memoised: the list is drawn again for every message anywhere, and a row changes only with
// its own session. So its props must keep their identity (see OverviewBody).
type RowProps = {
  session: SessionSummary; forms?: OpenForm[]; formsOnly?: boolean; names: (text: string) => string; arriving?: boolean
  onOpen: (id: string) => void; onForm: (form: OpenForm) => void
  /** `undo`: his own Dismiss, which takes the row's forms with it. */
  onDismiss: (session: SessionSummary, undo?: boolean, forms?: OpenForm[], formsOnly?: boolean) => void
}
const Row = memo(function Row({ session, forms = NO_FORMS, formsOnly = false, onOpen, onForm, names, onDismiss, arriving }: RowProps) {
  drawn('overview-row')
  // Fixed when the row is made: it fades in once, and a later redraw does not cut that short.
  const [fading] = useState(arriving === true)
  const machineName = useMachineName()
  const ago = useMessageAge(session.since, at => ageIn(Date.now() - at))
  const desktop = useDesktop()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const [pressed, setPressed] = useState<string | null>(null)
  const raw = session.state === 'waiting' ? session.ask?.text || session.ask?.before : session.state === 'failed' ? failureLine(session, session.error) : undefined
  const line = raw && names(raw)
  const choose = async (customId: string) => {
    if (busy || !session.ask) return
    setBusy(true)
    setPressed(customId)
    setFailed(null)
    try {
      const result = await pressControl({ type: 'button', customId, channelId: session.id, messageId: session.ask.messageId })
      if (result.type === 9) onOpen(session.id)
      else if (!result.acknowledged) setFailed("The bot didn't answer. Try again, or type your reply.")
      else onDismiss(session)
    } catch (e) {
      setFailed(failureText(e))
    } finally {
      setBusy(false)
    }
  }
  const title = names(session.title)
  const away = () => onDismiss(session, true, forms, formsOnly)
  const open = () => (formsOnly ? onForm(forms[0]!) : onOpen(session.id))
  const dismiss = <button className="icon-button ov-dismiss" onClick={away} aria-label="Dismiss" title="Dismiss">
    <Icon name="close" />
  </button>
  // On touch the place is a line of its own under the title, so the time stands straight after the title's words (running.css).
  const where = <span className="ov-where">{sideBySide([session.project, session.machine && machineName(session.machine)])}</span>
  const body = (
    <>
      <button className="ov-main" data-opens={formsOnly ? undefined : session.id} data-chat-of={session.id} onClick={open}>
        <StateDot state={shownState(session)} session={session} />
        <span className="ov-title" dir={desktop ? undefined : directionOf(title)}>
          {desktop ? <Leads text={title} /> : title}
          {desktop && <><span className="visually-hidden">, </span>{where}</>}
        </span>
        <span className="ov-age num">{ago}</span>
        {!desktop && where}
      </button>
      {desktop && dismiss}
      {line && <div className="ov-line" dir={typeof line === 'string' ? directionOf(line) : 'auto'}>{line}</div>}
      {extensions.map((e) => e.OverviewNote && <e.OverviewNote key={e.id} session={session} />)}
      {session.state === 'waiting' && !formsOnly &&
        (session.ask?.choices ? (
          <div className="action-row ov-choices">
            {session.ask.choices.map((c, i) => (
              <button key={c.customId} className={`button${STYLE[c.style] ?? ''}`} disabled={busy} onClick={() => void choose(c.customId)}>
                <Waits on={busy && pressed === c.customId} failed={!!failed} after={ANSWER_AFTER}>{c.label}</Waits>
              </button>
            ))}
          </div>
        ) : (
          <button className="ov-open" data-opens={session.id} onClick={() => onOpen(session.id)}>
            Open to answer <Icon name="chevron" size={14} />
          </button>
        ))}
      {forms.map((form) => (
        <button key={form.id} className="ov-form" onClick={() => onForm(form)}>
          <span dir="auto">{form.title}</span> <small>{formAsks(form)}</small> <Icon name="chevron" size={14} />
        </button>
      ))}
      {session.ask && <PressesWaiting channelId={session.id} messageId={session.ask.messageId} />}
      {failed && <div className="ov-line error">{failed}</div>}
    </>
  )
  return <div className={`ov-item${fading ? ' arriving' : ''}`} data-row-action="">
    {desktop ? body : <HoldRow key={requestKey(session)} card className="ov-hold" label={title} title={title} actions={!busy && [{ id: 'dismiss', label: 'Dismiss', icon: 'close', tone: 'destructive', quick: true, run: away }]}>{body}</HoldRow>}
  </div>
})

// A thread that waits only with forms: its row is the thread's, whatever its agent does meanwhile.
const FormsRow = memo(function FormsRow({ wait, ...row }: { wait: Wait } & Omit<RowProps, 'session' | 'forms' | 'formsOnly'>) {
  const title = useStore(d => formThread(d, wait.forms[0]!))
  const project = useStore(d => d.sessions[wait.id]?.project ?? null)
  const { machine } = wait.forms[0]!
  const session = useMemo((): SessionSummary => ({ id: wait.id, title, state: 'waiting', since: wait.at, machine, projectId: null, lastMessageId: null, project }), [wait.id, wait.at, title, machine, project])
  return <Row {...row} session={session} forms={wait.forms} formsOnly />
})

// An agent at rest whose shells or subagents go on. What they are is in its thread, over the message box.
const BesideRow = memo(function BesideRow({ session, names, onOpen }: Pick<RowProps, 'session' | 'names' | 'onOpen'>) {
  const machineName = useMachineName()
  const desktop = useDesktop()
  // Beside the name and the count a time would take the name's room, and the count's place, as it comes: on touch it ends the line
  // under the name, on a computer it stands at the end of the name's last line, or under that where it has no room.
  const shown = shownState(session), unheard = shown === 'unheard'
  const place = sideBySide([session.project, session.machine && machineName(session.machine)]), ends = !unheard && sampledEnds(session)
  const time = ends && <> <RunTime {...ends} /></>
  const where = <span className="ov-where">{time && !desktop ? <><span>{place}</span>{time}</> : place}</span>
  const title = names(session.title)
  const row = <button className="ov-main" data-opens={session.id} onClick={() => onOpen(session.id)}>
    <StateDot state={shown} session={session} />
    <span className="ov-title" dir={desktop ? undefined : directionOf(title)}>{desktop ? <span className="ov-words"><Leads text={title} /><span className="visually-hidden">, </span>{where}{time}</span> : title}</span>
    <span className="ov-age">{!unheard && <Tally of="running" n={backgroundOf(session)} />}</span>
    {!desktop && where}
  </button>
  return <div className="ov-item">{desktop ? row : <HoldRow card className="ov-hold" label={title} actions={null}>{row}</HoldRow>}</div>
})
const NO_SESSIONS: SessionSummary[] = []


type List = Exclude<SessionSummary['state'], 'idle'>
const LISTS: Record<List, { title: string; icon: IconName; none: string }> = {
  waiting: { title: STATE_WORDS.waiting, icon: 'bell', none: 'Nothing needs you' },
  failed: { title: 'Failed', icon: 'warn', none: 'No failed runs' },
  busy: { title: 'Running', icon: 'running', none: 'No agents running' },
  done: { title: 'Done since you looked', icon: 'check', none: 'No new completed runs' },
}
// Finished work is the least urgent: the newest few, the rest one click away.
const DONE_SHOWN = 4

// One list of Agents. Memoised: the panel around it is drawn again for its tabs and counts, and none of that is in these rows.
// `before`: only what finished before then, as the last part of Today, which says itself when there is nothing.
export const OverviewBody = memo(function OverviewBody({ onOpen: openLatest, onForm: formLatest, only, before }: { onOpen: (id: string) => void; onForm: (form: OpenForm) => void; only: List; before?: number }) {
  drawn('overview')
  const { sessions, read: how, failed, away, seen, waitsNow } = useStill({ ...useSessionsRead(), failed: useFleetFailed(), away: useAwaySaid(), seen: useStore((d) => d.seen), waitsNow: useWaits().rows })
  const users = useStore((d) => d.state?.users)
  // Mentions in a session's text as names. The same function until a name can have changed (the
  // channel list itself is replaced by every message), so rows are not drawn again for nothing.
  const named = useStore((d) => nameVersion(d.state))
  const names = useCallback(
    (text: string) => plain(text),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [users, named],
  )
  // His Dismiss hides a row on this device only and offers Undo for 8s, as Notifications does: a hidden
  // Waiting row may be a question he still owes. Dismissals in a row add up; one Undo brings them all back.
  // A question answered from its row goes without one.
  const [undo, setUndo] = useState<Array<() => void>>([])
  const offer = useOffer(undo.length > 0 && undo, () => setUndo([]))
  const at = useRef<HTMLDivElement>(null)
  const { onOpen, onForm, onDismiss } = useStable({ onOpen: openLatest, onForm: formLatest, onDismiss: (session: SessionSummary, offer?: boolean, forms = NO_FORMS, formsOnly?: boolean) => {
    const done = !formsOnly && dismiss(session)
    if (!offer) return
    const kept = [...forms]
    const back = () => {
      if (done) undismiss(done)
      for (const form of kept) dismissForm(form.thread_id, form, false).catch((e) => store.fail(e))
    }
    setUndo((was) => [...was, back])
    // One the hub refuses is back by itself, and is not Undo's to bring back.
    for (const form of forms) dismissForm(form.thread_id, form, true).catch((e) => {
      kept.splice(kept.indexOf(form), 1)
      if (!done && !kept.length) setUndo((was) => was.filter((u) => u !== back))
      store.fail(e)
    })
  } })
  // Before the hub's answer the forms are known and his agents' questions are those of earlier.
  const waits = useMemo(() => how === 'now' ? waitsNow : byAge([...waitsNow, ...Object.values(sessions).filter((s) => s.state === 'waiting' && visible(s) && !waitsNow.some((w) => w.id === s.id)).map((s): Wait => ({ id: s.id, at: s.since, session: s, forms: NO_FORMS }))]), [waitsNow, sessions, how])
  const now = only === 'waiting' ? [] : Object.values(sessions)
    .filter((s) => (only === 'done' ? isUnopened(s, seen) : s.state === only && visible(s)) && (!before || Date.parse(s.since) < before))
    .sort((a, b) => b.since.localeCompare(a.since))
  // Agents that rest while what they left running goes on: under those at work, not one of them.
  const beside = only === 'busy' ? Object.values(sessions).filter((s) => inBackground(s) && s.state !== 'busy').sort((a, b) => b.since.localeCompare(a.since)) : NO_SESSIONS
  // While the pointer rests on the list it stays as it was: a session that changes state or
  // arrives does not move or grow the row he is about to click. What changed lands when the
  // pointer leaves; meanwhile the button's count and the bell already say it.
  const [holding, setHolding] = useState(false)
  const kept = useRef<SessionSummary[] | null>(null)
  // Waiting is not held: it always reflects its badge, even with a pointer over an answered row.
  // Nor is what stands there until the hub's answer, or nothing at all: the answer takes its place under a pointer too.
  if (!holding || how !== 'now') kept.current = null
  else kept.current ??= now
  // Hold positions, not the current run's model, reasoning or step. A different
  // run must never inherit a selection under the pointer.
  const items = !kept.current ? now : kept.current.filter(visible).map((s) => {
    const live = sessions[s.id]
    if (only !== 'busy' || live?.state !== 'busy' || runKey(live) !== runKey(s)) return s
    return live === s ? s : keepRunClock({ ...s, model: live.model, lastStep: live.lastStep, asOf: live.asOf, unheard: live.unheard }, live)
  })
  const hold = {
    onPointerEnter: (e: React.PointerEvent) => e.pointerType === 'mouse' && setHolding(true),
    onPointerLeave: (e: React.PointerEvent) => e.pointerType === 'mouse' && setHolding(false),
  }
  const [allDone, setAllDone] = useState(false)
  // A row that was not in the list when it was opened fades in where it lands (its room is taken
  // at once, so nothing under it moves twice). Rows there from the start just show.
  const read = how === 'now'
  const known = useRef<Set<string> | null>(null)
  const shown = only === 'waiting' ? waits.map((w) => w.id) : items.map((s) => s.id)
  if (read) known.current ??= new Set(shown)
  useEffect(() => {
    for (const key of shown) known.current?.add(key)
  })
  const row = (id: string) => ({ onOpen, onForm, names, onDismiss, arriving: known.current !== null && !known.current.has(id) })
  const { title, icon, none } = LISTS[only]
  const noAgents = useStore(agentless)
  // What runs on a computer that is away nobody knows; what waits, failed or ended there the hub was told.
  const fleet = useFleet().machines, cut = fleet.filter((m) => m.online === false), there = fleet.filter((m) => m.online !== null).length
  return (<>
    {/* Outside the list: the pointer on it does not hold the rows as they are. What he brings back shows at once. */}
    {undo.length > 0 && at.current && createPortal(<PanelNotice text={undo.length === 1 ? 'Row dismissed' : `${undo.length} rows dismissed`} offer={offer}
      undo={() => { kept.current = null; for (const back of [...undo].reverse()) back(); setUndo([]) }} />, at.current.closest('.side-panel') ?? at.current)}
    <div ref={at} className="ov" {...hold}>
      {failed && !before && <NotLoaded line={shown.length + beside.length > 0} reads={readFleetAgain} meanwhile={shown.length + beside.length ? null : <Outlines of="session" label="Loading agents" />}>Couldn't load the agents.</NotLoaded>}
      {before && !shown.length ? null : !shown.length && !beside.length && how === 'not yet' ? !failed && <Outlines of="session" label="Loading agents" /> : !shown.length && !beside.length ? (noAgents ? <NoAgents icon="robot" /> : only === 'busy' && cut.length > 0 ? <Empty icon="running" title={cut.length === there ? noneWhileAway('runs', there) : none}>{cut.length < there && `${cut.map((m) => awayLine(m.name)).join(', ')}.`}</Empty> : <Empty done icon="check" title={none} />) : (
        // From earlier: to be read, and opened from the chats; its buttons belong to what is so now.
        <div className={`ov-section ${only}${read && !away ? '' : ' earlier'}`} inert={!read}>
          {only === 'busy' ? <>
            {items.length > 0 && <Running items={items} names={names} onOpen={onOpen} onDismiss={onDismiss} age={ageIn} known={known.current} />}
            {beside.length > 0 && <h3><BackgroundSign className="ov-section-icon" />In the background <span className="num">{beside.length}</span></h3>}
            {beside.map((s) => <BesideRow key={s.id} session={s} names={names} onOpen={onOpen} />)}
          </> : <>
            {before ? <h3 className="db-list-head">Before today, not opened <span className="num">{shown.length}</span></h3> : <h3>
              <Icon name={icon} size={16} className="ov-section-icon" />
              {title} <span className="num">{shown.length}</span>
            </h3>}
            {only === 'waiting' ? waits.map((w) => (w.session
              ? <Row key={`${w.id}:${requestKey(w.session)}`} session={w.session} forms={w.forms} {...row(w.id)} />
              : <FormsRow key={w.id} wait={w} {...row(w.id)} />
            )) : (only === 'done' && !allDone ? items.slice(0, DONE_SHOWN) : items).map((session) => <Row key={session.id} session={session} {...row(session.id)} />)}
          </>}
          {only === 'done' && items.length > DONE_SHOWN && (
            <button className="link-button ov-more" onClick={() => setAllDone(!allDone)}>
              {allDone ? 'Show fewer' : `Show ${items.length - DONE_SHOWN} more`}
            </button>
          )}
        </div>
      )}
    </div>
  </>)
})
