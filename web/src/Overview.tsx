// The Overview: every session across machines that needs the owner, failed,
// is running, or finished since he last looked. Derived on the hub with no
// model; buttons are mirrored only when it is safe to answer from a summary.

import { isMac } from './columns.ts'
import { elapsedRun } from './run-clock.ts'
import { Fragment, memo, useCallback, useEffect, useRef, useState } from 'react'
import { api, type SessionSummary } from './api.ts'
import { Icon } from './icons.tsx'
import { Empty } from './Panels.tsx'
import { extensions } from './extensions.tsx'
import { useStable } from './stable.ts'
import { byId, nameVersion, snowflakeGt, store, useMachineName, useStore, sessionCounts } from './store.ts'
import { drawn } from './perf.ts'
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
const Row = memo(function Row({ session, now, onOpen, names, onDismiss }: { session: SessionSummary; now: number; onOpen: (id: string) => void; names: (text: string) => string; onDismiss: (session: SessionSummary) => void }) {
  drawn('overview-row')
  const [chose, setChose] = useState<string | null>(null)
  const machineName = useMachineName()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const raw = session.state === 'waiting' ? session.ask?.text : session.state === 'failed' ? failureLine(session, session.error) : session.state === 'busy' ? (session.lastStep ? `Last step: ${session.lastStep}` : 'Working') : undefined
  const line = raw && names(raw)
  const runAge = elapsedRun(session)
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
    <div className="ov-item">
      <button className="ov-main" onClick={() => onOpen(session.id)}>
        <i className={`st ${session.state}`} />
        <span className="ov-title">
          {names(session.title)}
          <span className="ov-where">{[session.project, session.machine && machineName(session.machine)].filter(Boolean).join(' · ')}</span>
        </span>
        <span className="ov-age num">{session.state !== 'busy' ? age(session.since, now) : runAge !== null ? age(0, runAge) : ''}</span>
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

const SECTIONS: Array<{ state: SessionSummary['state']; title: string }> = [
  { state: 'waiting', title: 'Needs you' },
  { state: 'failed', title: 'Failed' },
  { state: 'busy', title: 'Running' },
  { state: 'done', title: 'Done since you looked' },
]

// Wide (2000px of page and up, so a 1920 screen keeps the list): what needs the reader as a band of cards, then every machine's agents
// side by side, with extensions' footers and what finished in a rail from 2400px.
function useWidth() {
  const ref = useRef<HTMLElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, width] as const
}

const RANK: Record<string, number> = { busy: 0, waiting: 1, failed: 2, done: 3, idle: 4 }

function Grid({ width, groups, list, now, onOpen, names, onDismiss, hold }: { hold: React.HTMLAttributes<HTMLElement>; width: number; groups: Array<{ state: SessionSummary['state']; title: string; items: SessionSummary[] }>; list: SessionSummary[]; now: number; onOpen: (id: string) => void; names: (text: string) => string; onDismiss: (s: SessionSummary) => void }) {
  const machines = useStore((d) => d.machines)
  const machineName = useMachineName()
  const needs = [...groups[0]!.items, ...groups[1]!.items]
  const done = groups[3]!.items
  const rail = width >= 2400
  const footers = extensions.map((e) => e.OverviewFooter && <e.OverviewFooter key={e.id} onOpen={onOpen} />)
  const named = [...new Set([...machines.map((m) => m.name), ...list.map((s) => s.machine).filter((m): m is string => Boolean(m))])]
  return (
    <div className={`ovg${rail ? ' with-rail' : ''}`} {...hold}>
      <div>
        <div className="ovg-band">
          <h3>Needs you{needs.length > 0 && <> · <span className="num">{needs.length}</span></>}</h3>
          <div className="ovg-cards">
            {needs.length === 0 && <div className="ov-empty">Nothing from the agents needs you.</div>}
            {needs.map((session) => <Row key={session.id} session={session} now={now} onOpen={onOpen} names={names} onDismiss={onDismiss} />)}
            {extensions.map((e) => e.OverviewSection && <e.OverviewSection key={e.id} onOpen={onOpen} />)}
          </div>
        </div>
        <div className="ovg-band">
          <h3>Agents by machine</h3>
          <div className="ovg-machines">
            {named.map((name) => {
              const m = machines.find((x) => x.name === name)
              const mine = list.filter((s) => s.machine === name).sort((a, b) => RANK[a.state]! - RANK[b.state]! || b.since.localeCompare(a.since))
              const shown = mine.slice(0, 8)
              return (
                <div key={name} className="ovg-machine">
                  <div className="ovg-machine-head">
                    <i className={`dot${m?.online === false ? ' off' : ''}`} />
                    <b>{machineName(name)}</b>
                    <span className="ovg-counts num">{m?.online === false ? 'offline' : [m?.running && `${m.running} running`, m?.waiting && `${m.waiting} waiting`, m?.failed && `${m.failed} failed`].filter(Boolean).join(' · ') || 'idle'}</span>
                  </div>
                  {shown.length === 0 && <div className="ov-empty">No sessions lately.</div>}
                  {shown.map((s) => {
                    const run = elapsedRun(s)
                    const line = s.state === 'busy' ? s.lastStep : s.state === 'waiting' ? s.ask?.text : s.state === 'failed' ? failureLine(s, s.error) : undefined
                    return (
                      <button key={s.id} className={`ovg-row ${s.state}`} onClick={() => onOpen(s.id)}>
                        <i className={`st ${s.state}`} />
                        <span className="ovg-row-text">
                          <span className="ovg-row-title">{names(s.title)}</span>
                          {line && <span className="ovg-row-line">{names(line)}</span>}
                        </span>
                        <span className="ov-age num">{s.state === 'busy' && run !== null ? age(0, run) : age(s.since, now)}</span>
                      </button>
                    )
                  })}
                  {mine.length > shown.length && <div className="ovg-more num">{mine.length - shown.length} older</div>}
                </div>
              )
            })}
          </div>
        </div>
        {!rail && footers}
      </div>
      {rail && (
        <aside className="ovg-rail">
          {footers}
          {done.length > 0 && (
            <div className="ov-section">
              <h3>Done since you looked · <span className="num">{done.length}</span></h3>
              {done.map((session) => <Row key={session.id} session={session} now={now} onOpen={onOpen} names={names} onDismiss={onDismiss} />)}
            </div>
          )}
        </aside>
      )}
    </div>
  )
}

// What needs you across the hub, as rows: the Overview page, and on a wide screen the
// Activity column beside every conversation.
export function OverviewBody({ onOpen: openLatest, footer = true, width = 0 }: { onOpen: (id: string) => void; footer?: boolean; width?: number }) {
  drawn('overview')
  const sessions = useStore((d) => d.sessions)
  const machines = useStore((d) => d.machines)
  const machineName = useMachineName()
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
  if (width >= 2000) return <Grid width={width} groups={groups} list={list} now={now} onOpen={onOpen} names={names} onDismiss={onDismiss} hold={hold} />
  return (
    <div className="ov" {...hold}>
      {machines.length > 0 && (
        <div className="ov-machines">
          {machines.map((m) => {
            const inner = (
              <>
                <i className={`dot${m.online === false ? ' off' : ''}`} />
                <b>{machineName(m.name)}</b> {m.online === false ? 'offline' : m.failed ? `${m.failed} failed` : m.running ? `${m.running} running` : m.waiting ? `${m.waiting} waiting` : 'idle'}
              </>
            )
            return <span key={m.name}>{inner}</span>
          })}
        </div>
      )}
      {groups.every((g) => g.items.length === 0) && more === 0 && <Empty icon="check" title="Nothing needs you">{running ? `${running} running.` : undefined}</Empty>}
      {groups.map((group) => (
        <Fragment key={group.state}>
          {group.items.length > 0 && (
            <div className="ov-section">
              <h3>
                {group.title} · <span className="num">{group.items.length}</span>
              </h3>
              {group.items.map((session) => (
                <Row key={session.id} session={session} now={now} onOpen={onOpen} names={names} onDismiss={onDismiss} />
              ))}
            </div>
          )}
          {group.state === 'waiting' && extensions.map((e) => e.OverviewSection && <e.OverviewSection key={e.id} onOpen={onOpen} />)}
        </Fragment>
      ))}
      {footer && extensions.map((e) => e.OverviewFooter && <e.OverviewFooter key={e.id} onOpen={onOpen} />)}
    </div>
  )
}

// Wide screens (2400px and up): the Overview as a column beside the open conversation.
export function ActivityPane({ onOpen, onClose }: { onOpen: (id: string) => void; onClose: () => void }) {
  return (
    <aside className="side-panel activity-pane" role="complementary" aria-label="Activity">
      <header className="panel-head">
        <Icon name="eye" size={20} className="panel-icon" />
        <button className="panel-title link-title" onClick={() => onOpen('overview')} title="Open the Overview">Activity</button>
        <button className="icon-button panel-close" onClick={onClose} aria-label="Close Activity" title="Close">
          <Icon name="close" size={18} />
        </button>
      </header>
      <div className="panel-body">
        <OverviewBody onOpen={onOpen} />
      </div>
    </aside>
  )
}

export function Overview({ onMenu, onOpen, onSearch }: { onMenu: () => void; onOpen: (id: string) => void; onSearch: () => void }) {
  const sessions = useStore((d) => d.sessions)
  const machines = useStore((d) => d.machines)
  const counts = sessionCounts(sessions)
  const active = counts.waiting + counts.busy + counts.failed
  const [page, width] = useWidth()
  return (
    <section ref={page} className="chat overview">
      <header className="chat-header">
        <button className="icon-button menu" onClick={onMenu} aria-label="Channels">
          <Icon name="back" size={22} className="phone-only" />
          <Icon name="sidebar" size={20} className="desk-only-icon" />
        </button>
        <div className="chat-titles">
          <span className="chat-title">
            <Icon name="eye" size={20} className="title-icon" />
            Overview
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
      <div className="messages">
        <OverviewBody onOpen={onOpen} width={width} />
      </div>
    </section>
  )
}
