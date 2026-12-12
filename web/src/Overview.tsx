// The Overview: every session across machines that needs the owner, failed,
// is running, or finished since he last looked. Derived on the hub with no
// model; buttons are mirrored only when it is safe to answer from a summary.

import { isMac } from './columns.ts'
import { Running } from './Running.tsx'
import { Fragment, memo, useCallback, useEffect, useRef, useState } from 'react'
import { api, type SessionSummary } from './api.ts'
import { Icon, type IconName } from './icons.tsx'
import { Empty } from './Panels.tsx'
import { extensions } from './extensions.tsx'
import { useStable } from './stable.ts'
import { byId, nameVersion, snowflakeGt, store, useMachineName, useStore, sessionCounts } from './store.ts'
import { drawn } from './perf.ts'
import { DashboardBody } from './Dashboard.tsx'
import { useScrollAnchor } from './scroll-anchor.ts'
import { plain } from './text.ts'
import { failureLine } from './retrying.ts'

function age(iso: string | number, now: number) {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000))
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86_400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86_400)}d`
}

export const STYLE: Record<number, string> = { 1: ' primary', 3: ' success', 4: ' danger' }

// Dismissed items stay hidden until the session changes again (its `since` moves on).
const dismissed: Record<string, string> = JSON.parse(localStorage.getItem('dismissed') ?? '{}')
function dismiss(session: SessionSummary) {
  if (session.state === 'done') store.markSeen(session.id)
  dismissed[session.id] = session.since
  localStorage.setItem('dismissed', JSON.stringify(dismissed))
}

// Memoised: the Overview is drawn again for every message anywhere, and a row changes only with
// its own session. So its props must keep their identity (see OverviewBody).
const Row = memo(function Row({ session, now, onOpen, names, onDismiss, arriving }: { session: SessionSummary; now: number; onOpen: (id: string) => void; names: (text: string) => string; onDismiss: (session: SessionSummary) => void; arriving?: boolean }) {
  drawn('overview-row')
  // Fixed when the row is made: it fades in once, and a later redraw does not cut that short.
  const [fading] = useState(arriving === true)
  const [chose, setChose] = useState<string | null>(null)
  const machineName = useMachineName()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const raw = session.state === 'waiting' ? session.ask?.text : session.state === 'failed' ? failureLine(session, session.error) : undefined
  const line = raw && names(raw)
  const choose = async (customId: string, label: string) => {
    if (busy || !session.ask) return
    setBusy(true)
    setFailed(null)
    try {
      const result = await api.interaction({ type: 'button', customId, channelId: session.id, messageId: session.ask.messageId })
      if (result.type === 9) onOpen(session.id)
      else if (!result.acknowledged) setFailed("The bot didn't answer. Try again, or type your reply.")
      else setChose(label)
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className={`ov-item${fading ? ' arriving' : ''}`}>
      <button className="ov-main" onClick={() => onOpen(session.id)}>
        <i className={`st ${session.state}`} />
        <span className="ov-title">
          {names(session.title)}
          <span className="ov-where">{[session.project, session.machine && machineName(session.machine)].filter(Boolean).join(' · ')}</span>
        </span>
        <span className="ov-age num">{age(session.since, now)}</span>
      </button>
      <button className="icon-button ov-dismiss" onClick={() => onDismiss(session)} aria-label="Dismiss" title="Dismiss">
        <Icon name="close" size={16} />
      </button>
      {line && <div className="ov-line">{line}</div>}
      {extensions.map((e) => e.OverviewNote && <e.OverviewNote key={e.id} session={session} />)}
      {session.state === 'waiting' &&
        (chose ? (
          <div className="ov-line num">
            Chose {chose} · {new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })}
          </div>
        ) : session.ask?.choices ? (
          <div className="action-row ov-choices">
            {session.ask.choices.map((c, i) => (
              <button key={c.customId} className={`button${STYLE[c.style] ?? ''}${busy ? ' busy' : ''}`} disabled={busy} onClick={() => void choose(c.customId, c.label)}>
                {c.label}
              </button>
            ))}
          </div>
        ) : (
          <button className="ov-open" onClick={() => onOpen(session.id)}>
            Open to answer <Icon name="chevron" size={14} />
          </button>
        ))}
      {failed && <div className="ov-line error">{failed}</div>}
    </div>
  )
})

const SECTIONS: Array<{ state: SessionSummary['state']; title: string; icon: IconName }> = [
  { state: 'waiting', title: 'Needs you', icon: 'bell' },
  { state: 'failed', title: 'Failed', icon: 'warn' },
  { state: 'busy', title: 'Running', icon: 'bolt' },
  { state: 'done', title: 'Done since you looked', icon: 'check' },
]
// Finished work is the least urgent: the newest few, the rest one click away.
const DONE_SHOWN = 4

// What needs you across the hub, as rows: the Dashboard's sessions (it draws the machines itself).
export function OverviewBody({ onOpen: openLatest }: { onOpen: (id: string) => void }) {
  drawn('overview')
  const sessions = useStore((d) => d.sessions)
  const seen = useStore((d) => d.seen)
  const users = useStore((d) => d.state?.users)
  // Mentions in a session's text as names. The same function until a name can have changed (the
  // channel list itself is replaced by every message), so rows are not drawn again for nothing.
  const named = useStore((d) => nameVersion(d.state))
  const names = useCallback(
    (text: string) =>
      plain(
        text,
        (id) => {
          const u = users?.find((x) => x.id === id)
          return u ? (u.global_name ?? u.username) : null
        },
        (id) => (store.data.state && byId(store.data.state.channels, id)?.name) ?? null,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [users, named],
  )
  const [now, setNow] = useState(Date.now())
  const { onOpen, onDismiss } = useStable({ onOpen: openLatest, onDismiss: (session: SessionSummary) => (dismiss(session), setNow(Date.now())) })
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(id)
  }, [])
  const list = Object.values(sessions)
  const sorted = SECTIONS.map((section) => ({
    ...section,
    items: list
      .filter((s) => s.state === section.state && dismissed[s.id] !== s.since && (section.state !== 'done' || snowflakeGt(s.lastMessageId, seen[s.id])))
      .sort((a, b) => (section.state === 'waiting' ? a.since.localeCompare(b.since) : b.since.localeCompare(a.since))),
  }))
  // While the pointer rests on the list it stays as it was: a session that changes state or
  // arrives does not move or grow the row he is about to click. What changed lands when the
  // pointer leaves; meanwhile the sidebar's "need you" count and the bell already say it.
  const [holding, setHolding] = useState(false)
  const kept = useRef<SessionSummary[][] | null>(null)
  if (!holding) kept.current = null
  else kept.current ??= sorted.map((g) => g.items)
  const groups = kept.current ? sorted.map((g, i) => ({ ...g, items: kept.current![i]!.filter((s) => dismissed[s.id] !== s.since) })) : sorted
  const hold = {
    onPointerEnter: (e: React.PointerEvent) => e.pointerType === 'mouse' && setHolding(true),
    onPointerLeave: (e: React.PointerEvent) => e.pointerType === 'mouse' && setHolding(false),
  }
  const running = groups[2]!.items.length
  // Items an extension holds for the person (its Inbox count): the Overview is not empty while there are any.
  const more = extensions.reduce((sum, e) => sum + (e.useInboxCount?.() ?? 0), 0)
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
      {groups.every((g) => g.items.length === 0) && more === 0 && <Empty icon="check" title="Nothing needs you">{running ? `${running} running.` : undefined}</Empty>}
      {groups.map((group) => (
        <Fragment key={group.state}>
          {group.items.length > 0 && (
            <div className={`ov-section ${group.state}`}>
              {group.state === 'busy' ? (
                <Running items={group.items} names={names} onOpen={onOpen} onDismiss={onDismiss} age={age} now={now} known={known.current} />
              ) : <>
                <h3>
                  <Icon name={group.icon} size={16} className="ov-section-icon" />
                  {group.title} · <span className="num">{group.items.length}</span>
                </h3>
                {(group.state === 'done' && !allDone ? group.items.slice(0, DONE_SHOWN) : group.items).map((session) => (
                  <Row key={session.id} session={session} now={now} onOpen={onOpen} names={names} onDismiss={onDismiss} arriving={known.current !== null && !known.current.has(`${group.state}:${session.id}`)} />
                ))}
              </>}
              {group.state === 'done' && group.items.length > DONE_SHOWN && (
                <button className="link-button ov-more" onClick={() => setAllDone(!allDone)}>
                  {allDone ? 'Show fewer' : `Show ${group.items.length - DONE_SHOWN} more`}
                </button>
              )}
            </div>
          )}
          {group.state === 'waiting' && extensions.map((e) => e.OverviewSection && <e.OverviewSection key={e.id} onOpen={onOpen} />)}
        </Fragment>
      ))}
      {extensions.map((e) => e.OverviewFooter && <e.OverviewFooter key={e.id} onOpen={onOpen} />)}
    </div>
  )
}

export function Overview({ onMenu, onOpen, onSearch }: { onMenu: () => void; onOpen: (id: string) => void; onSearch: () => void }) {
  const sessions = useStore((d) => d.sessions)
  const machines = useStore((d) => d.machines)
  const counts = sessionCounts(sessions)
  const active = counts.waiting + counts.busy + counts.failed
  // Rows arrive and leave by themselves: what he is looking at stays where it is.
  const scroller = useRef<HTMLDivElement>(null)
  useScrollAnchor(scroller)
  return (
    <section className="chat overview">
      <header className="chat-header">
        <button className="icon-button menu" onClick={onMenu} aria-label="Channels">
          <Icon name="back" size={22} className="phone-only" />
          <Icon name="sidebar" size={20} className="desk-only-icon" />
        </button>
        <div className="chat-titles">
          <span className="chat-title">
            <Icon name="eye" size={20} className="title-icon" />
            Dashboard
          </span>
          <span className="chat-sub">
            {machines.length} {machines.length === 1 ? 'machine' : 'machines'} · {active} active {active === 1 ? 'session' : 'sessions'}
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
