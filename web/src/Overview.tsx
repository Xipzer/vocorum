// The Overview: every session across machines that needs the owner, failed,
// is running, or finished since he last looked. Derived on the hub with no
// model; buttons are mirrored only when it is safe to answer from a summary.

import { isMac } from './columns.ts'
import { Running } from './Running.tsx'
import { HoldRow } from './HoldRow.tsx'
import { useDesktop } from './viewport.ts'
import { runKey } from './run-actions.tsx'
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useOffer } from './offer.ts'
import { api, type SessionSummary } from './api.ts'
import { Icon, type IconName } from './icons.tsx'
import { ChannelsButton } from './ChannelsButton.tsx'
import { Empty } from './Empty.tsx'
import { extensions } from './extensions.tsx'
import { useStable } from './stable.ts'
import { nameVersion, snowflakeGt, store, useMachineName, useStore, sessionCounts } from './store.ts'
import { failureText } from './failure.ts'
import { useNeeds } from './inbox-alerts.ts'
import { useMessageAge } from './message-age.ts'
import { keepRunClock } from './run-clock.ts'
import { drawn } from './perf.ts'
import { DashboardBody } from './Dashboard.tsx'
import { useScrollAnchor } from './scroll-anchor.ts'
import { plain } from './text.ts'
import { failureLine } from './retrying.ts'
import { pressControl } from './press.ts'
import { PressesWaiting } from './Waits.tsx'

function age(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86_400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86_400)}d`
}

export const STYLE: Record<number, string> = { 1: ' primary', 3: ' success', 4: ' danger' }

// Old dismissals stored just `since`. Distinguish a new question even if it
// arrives in the same millisecond, and keep the badge live with the panel closed.
let dismissed: Record<string, string> = JSON.parse(localStorage.getItem('dismissed') ?? '{}')
const listeners = new Set<() => void>()
const subscribe = (notify: () => void) => { listeners.add(notify); return () => { listeners.delete(notify) } }
const requestKey = (s: SessionSummary) => s.state === 'waiting' && s.ask ? `${s.since}:${s.ask.messageId}` : s.since
const visible = (s: SessionSummary) => dismissed[s.id] !== s.since && dismissed[s.id] !== requestKey(s)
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

// What needs him: waits and failed runs, and those of them he dismissed. Every count of them is one of these,
// so a number never says more than the rows under it.
export function useNeedsYou() {
  const needs = useNeeds()
  const hidden = useSyncExternalStore(subscribe, () => dismissed)
  return useMemo(() => {
    const shown = needs.filter(visible)
    return {
      waiting: shown.filter(s => s.state === 'waiting').sort((a, b) => a.since.localeCompare(b.since)),
      failed: shown.filter(s => s.state === 'failed'),
      dismissed: needs.filter(s => !visible(s)),
    }
  }, [needs, hidden])
}
export const useWaiting = () => useNeedsYou().waiting
/** What the extensions hold for him beside the agents: their own rows on the page, in no session here. */
export const useExtensionNeeds = () => extensions.reduce((sum, e) => sum + (e.useInboxCount?.() ?? 0), 0)

// Memoised: the Overview is drawn again for every message anywhere, and a row changes only with
// its own session. So its props must keep their identity (see OverviewBody).
const Row = memo(function Row({ session, onOpen, names, onDismiss, arriving }: { session: SessionSummary; onOpen: (id: string) => void; names: (text: string) => string; onDismiss: (session: SessionSummary, undo?: boolean) => void; arriving?: boolean }) {
  drawn('overview-row')
  // Fixed when the row is made: it fades in once, and a later redraw does not cut that short.
  const [fading] = useState(arriving === true)
  const machineName = useMachineName()
  const ago = useMessageAge(session.since, at => age(Date.now() - at))
  const desktop = useDesktop()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const raw = session.state === 'waiting' ? session.ask?.text : session.state === 'failed' ? failureLine(session, session.error) : undefined
  const line = raw && names(raw)
  const choose = async (customId: string) => {
    if (busy || !session.ask) return
    setBusy(true)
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
  const dismiss = <button className="icon-button ov-dismiss" onClick={() => onDismiss(session, true)} aria-label="Dismiss" title="Dismiss">
    <Icon name="close" size={16} />
  </button>
  // On touch the place is a line of its own under the title, so the time stands straight after the title's words (running.css).
  const where = <span className="ov-where">{[session.project, session.machine && machineName(session.machine)].filter(Boolean).join(' · ')}</span>
  const body = (
    <>
      <button className="ov-main" onClick={() => onOpen(session.id)}>
        <i className={`st ${session.state}`} />
        <span className="ov-title">
          {title}
          {desktop && where}
        </span>
        <span className="ov-age num">{ago}</span>
        {!desktop && where}
      </button>
      {desktop && dismiss}
      {line && <div className="ov-line">{line}</div>}
      {extensions.map((e) => e.OverviewNote && <e.OverviewNote key={e.id} session={session} />)}
      {session.state === 'waiting' &&
        (session.ask?.choices ? (
          <div className="action-row ov-choices">
            {session.ask.choices.map((c, i) => (
              <button key={c.customId} className={`button${STYLE[c.style] ?? ''}${busy ? ' busy' : ''}`} disabled={busy} onClick={() => void choose(c.customId)}>
                {c.label}
              </button>
            ))}
          </div>
        ) : (
          <button className="ov-open" onClick={() => onOpen(session.id)}>
            Open to answer <Icon name="chevron" size={14} />
          </button>
        ))}
      {session.ask && <PressesWaiting channelId={session.id} messageId={session.ask.messageId} />}
      {failed && <div className="ov-line error">{failed}</div>}
    </>
  )
  return <div className={`ov-item${fading ? ' arriving' : ''}`} data-row-action="">
    {desktop ? body : <HoldRow key={requestKey(session)} className="ov-hold" label={title} title={title} actions={!busy && [{ id: 'dismiss', label: 'Dismiss', icon: 'close', tone: 'destructive', quick: true, run: () => onDismiss(session, true) }]}>{body}</HoldRow>}
  </div>
})

const SECTIONS: Array<{ state: SessionSummary['state']; title: string; icon: IconName }> = [
  { state: 'waiting', title: 'Needs you', icon: 'bell' },
  { state: 'failed', title: 'Failed', icon: 'warn' },
  { state: 'busy', title: 'Running', icon: 'bolt' },
  { state: 'done', title: 'Done since you looked', icon: 'check' },
]
// Finished work is the least urgent: the newest few, the rest one click away.
const DONE_SHOWN = 4

// What needs you across the hub, as rows: the Dashboard's sessions (it draws the machines itself). Memoised: the
// Dashboard is drawn again for every reading of the machines and by its own clock, and none of that is in these rows.
export const OverviewBody = memo(function OverviewBody({ onOpen: openLatest, only }: { onOpen: (id: string) => void; only?: Exclude<SessionSummary['state'], 'idle'> }) {
  drawn('overview')
  const sessions = useStore((d) => d.sessions)
  const seen = useStore((d) => d.seen)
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
  const [undo, setUndo] = useState<Dismissal[]>([])
  const offer = useOffer(undo.length > 0 && undo, () => setUndo([]))
  const { onOpen, onDismiss } = useStable({ onOpen: openLatest, onDismiss: (session: SessionSummary, offer?: boolean) => {
    const done = dismiss(session)
    if (offer) setUndo((was) => [...was, done])
  } })
  const waiting = useWaiting()
  const list = Object.values(sessions)
  const sorted = SECTIONS.map((section) => ({
    ...section,
    items: section.state === 'waiting' ? waiting : list
      .filter((s) => s.state === section.state && visible(s) && (section.state !== 'done' || snowflakeGt(s.lastMessageId, seen[s.id])))
      .sort((a, b) => b.since.localeCompare(a.since)),
  }))
  // While the pointer rests on the list it stays as it was: a session that changes state or
  // arrives does not move or grow the row he is about to click. What changed lands when the
  // pointer leaves; meanwhile the sidebar's "need you" count and the bell already say it.
  const [holding, setHolding] = useState(false)
  const kept = useRef<SessionSummary[][] | null>(null)
  // The dedicated Waiting tab always reflects its badge, even with a pointer over an answered row.
  if (!holding || only === 'waiting') kept.current = null
  else kept.current ??= sorted.map((g) => g.items)
  // Hold positions, not the current run's model, reasoning or step. A different
  // run must never inherit a selection under the pointer.
  const groups = kept.current ? sorted.map((g, i) => {
    const items = kept.current![i]!.filter(visible)
    if (g.state !== 'busy') return { ...g, items }
    return { ...g, items: items.map(s => {
      const live = sessions[s.id]
      if (live?.state !== 'busy' || runKey(live) !== runKey(s)) return s
      return live === s ? s : keepRunClock({ ...s, model: live.model, lastStep: live.lastStep }, live)
    }) }
  }) : sorted
  const hold = {
    onPointerEnter: (e: React.PointerEvent) => e.pointerType === 'mouse' && setHolding(true),
    onPointerLeave: (e: React.PointerEvent) => e.pointerType === 'mouse' && setHolding(false),
  }
  const running = groups[2]!.items.length
  // Items an extension holds for the person (its Inbox count): the Overview is not empty while there are any.
  const more = useExtensionNeeds()
  const [allDone, setAllDone] = useState(false)
  // A row that was not on the page when it was opened fades in where it lands (its room is taken
  // at once, so nothing under it moves twice). Rows there from the start just show.
  const read = useStore((d) => d.sessionsRead)
  const known = useRef<Set<string> | null>(null)
  const shown = groups.flatMap((g) => g.items.map((s) => `${g.state}:${s.id}`))
  if (read) known.current ??= new Set(shown)
  useEffect(() => {
    for (const key of shown) known.current?.add(key)
  })
  return (
    <div className="ov" {...hold}>
      {undo.length > 0 && <div className="panel-meta inbox-feedback ov-feedback" role="status" {...offer}>
        {undo.length === 1 ? 'Row dismissed' : `${undo.length} rows dismissed`}
        <button className="link-button" onClick={() => { for (const done of [...undo].reverse()) undismiss(done); setUndo([]) }}>Undo</button>
      </div>}
      {only ? !groups.find(g => g.state === only)?.items.length && <Empty done icon="check" title={{busy: 'No agents running', waiting: 'Nothing waiting for you', failed: 'No failed runs', done: 'No new completed runs'}[only]} /> : groups.every((g) => g.items.length === 0) && more === 0 && <Empty done icon="check" title="Nothing needs you">{running ? `${running} running.` : undefined}</Empty>}
      {groups.filter(g => !only || g.state === only).map((group) => (
        <Fragment key={group.state}>
          {group.items.length > 0 && (
            <div className={`ov-section ${group.state}`}>
              {group.state === 'busy' ? (
                <Running items={group.items} names={names} onOpen={onOpen} onDismiss={onDismiss} age={age} known={known.current} />
              ) : <>
                <h3>
                  <Icon name={group.icon} size={16} className="ov-section-icon" />
                  {group.title} · <span className="num">{group.items.length}</span>
                </h3>
                {(group.state === 'done' && !allDone ? group.items.slice(0, DONE_SHOWN) : group.items).map((session) => (
                  <Row key={session.state === 'waiting' ? `${session.id}:${requestKey(session)}` : session.id} session={session} onOpen={onOpen} names={names} onDismiss={onDismiss} arriving={known.current !== null && !known.current.has(`${group.state}:${session.id}`)} />
                ))}
              </>}
              {group.state === 'done' && group.items.length > DONE_SHOWN && (
                <button className="link-button ov-more" onClick={() => setAllDone(!allDone)}>
                  {allDone ? 'Show fewer' : `Show ${group.items.length - DONE_SHOWN} more`}
                </button>
              )}
            </div>
          )}
          {!only && group.state === 'waiting' && extensions.map((e) => e.OverviewSection && <e.OverviewSection key={e.id} onOpen={onOpen} />)}
        </Fragment>
      ))}
      {!only && extensions.map((e) => e.OverviewFooter && <e.OverviewFooter key={e.id} onOpen={onOpen} />)}
    </div>
  )
})

export function Overview({ onMenu, onOpen, onSearch }: { onMenu: () => void; onOpen: (id: string) => void; onSearch: () => void }) {
  const sessions = useStore((d) => d.sessions)
  const machines = useStore((d) => d.machines)
  const { busy } = sessionCounts(sessions)
  // Rows arrive and leave by themselves: what he is looking at stays where it is.
  const scroller = useRef<HTMLDivElement>(null)
  useScrollAnchor(scroller)
  return (
    <section className="chat overview">
      <header className="chat-header">
        <ChannelsButton onMenu={onMenu} />
        <div className="chat-titles">
          <span className="chat-title">
            <Icon name="eye" size={20} className="title-icon" />
            Dashboard
          </span>
          <span className="chat-sub">
            {machines.length} {machines.length === 1 ? 'machine' : 'machines'}{busy > 0 && ` · ${busy} running`}
          </span>
        </div>
        <span className="chat-actions">
          <button className="icon-button" onClick={onSearch} aria-label="Search messages" title={`Search (${isMac ? "⌘F" : "Ctrl+F"})`}>
            <Icon name="search" />
          </button>
        </span>
      </header>
      <div className="messages" ref={scroller}>
        <DashboardBody onOpen={onOpen} />
      </div>
    </section>
  )
}
