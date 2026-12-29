// Asked, a list of Agents: what he asked of the agents and what became of each, so that none of it is kept in his head.
// The machines hold it (src/asks.ts); it is read as the list opens and while it is looked at.

import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import type { Ask, AsksReply, AskState } from '../../src/asks-types.ts'
import { ApiError, call } from './api.ts'
import { awayLine, howAway, noneSaidYet, noneWhileAway } from './computer-away.ts'
import { Empty } from './Empty.tsx'
import { lasted } from './expected.ts'
import { useFleet } from './fleet.ts'
import { useAwaySaid } from './hub-away.ts'
import { hubNow } from './hub-clock.ts'
import { Icon } from './icons.tsx'
import { lastRead } from './last-read.ts'
import { Outlines } from './Outlines.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { useMessageAge } from './message-age.ts'
import { Panel, type Jump } from './Panels.tsx'
import { drawn } from './perf.ts'
import { useStable } from './stable.ts'
import { useStill } from './StillRows.tsx'
import { STATE_WORDS } from './state-words.ts'
import { machineName, nameVersion, store, useStore } from './store.ts'
import { ageIn, plain } from './text.ts'
import { whileSeen } from './while-seen.ts'
import { Led } from './Led.tsx'
import { narrowed } from '../../src/finder.ts'

export const hasAsked = () => store.data.state?.features?.includes('asks') === true
const EVERY = 30_000, DAYS = 14
const SHOWN = 6

const kept = lastRead<AsksReply>('asks', undefined, true)
const idOf = (a: Ask) => `${a.machine} ${a.id}`
const over = (a: Ask) => a.state === 'done' || a.state === 'not-doing'
// A short word the run that read it answered is no request he would look for.
const trivial = (a: Ask) => a.state === 'done' && (!a.note || a.note === 'answered')
const GROUPS: Array<{ title: string; dot: string; of: AskState[] }> = [
  { title: STATE_WORDS.waiting, dot: 'waiting', of: ['waiting-you'] },
  { title: 'Not started', dot: 'idle', of: ['open', 'queued'] },
  { title: 'Being worked on', dot: 'busy', of: ['doing', 'waiting-agent'] },
  { title: 'Done', dot: 'done', of: ['done', 'not-doing'] },
]

function useAsks(thread?: string) {
  const [reply, setReply] = useState<AsksReply | null>(null), [failed, setFailed] = useState(false)
  const [asked, again] = useState(0)
  const viewer = useStore((d) => d.viewerVersion)
  useEffect(() => {
    let out: AbortController | null = null
    setReply(null)
    const read = async () => {
      out?.abort()
      const mine = (out = new AbortController())
      try {
        const got = await call<AsksReply>(`/client/asks?since=${hubNow() - DAYS * 86_400_000}${thread ? `&thread=${thread}` : ''}`, { signal: mine.signal })
        if (mine.signal.aborted) return
        setReply(got)
        setFailed(false)
        if (!thread) kept.set(got)
      } catch (e) {
        if (mine.signal.aborted) return
        if (e instanceof ApiError && [401, 403, 404].includes(e.status)) kept.drop()
        setFailed(true)
      }
    }
    const off = whileSeen(() => void read(), EVERY)
    return () => { off(); out?.abort() }
  }, [viewer, asked, thread])
  const last = reply ? null : kept.get()?.value ?? null, earlier = useMemo(() => (last && thread ? { ...last, asks: last.asks.filter((a) => a.thread === thread) } : last), [last, thread])
  return { reply: reply ?? earlier, earlier: !reply && !!earlier, failed, again: useCallback(() => again((n) => n + 1), []) }
}

type Go = { jump: (a: Ask) => void; names: (text: string) => string; settle: (a: Ask, state: 'done' | 'open') => void }
/** `said`: he said so here just now. What stood in its lines stays, so that nothing in the row moves under his finger. */
const AskRow = memo(function AskRow({ a, note, said, dot, here, busy, go }: { a: Ask; note: string | undefined; said: boolean; dot: string; /** In its own thread, whose name says nothing. */ here: boolean; busy: boolean; go: Go }) {
  drawn('ask-row')
  const closed = over(a), time = useMessageAge(new Date(closed ? a.changed : a.at).toISOString(), (t) => ageIn(hubNow() - t))
  // Being worked on says little once nothing has changed for days.
  const silent = hubNow() - a.changed, still = (a.state === 'doing' || a.state === 'waiting-agent') && silent > 86_400_000 ? lasted(silent) : ''
  const about = `${said ? 'Your own word. ' : ''}${a.state === 'not-doing' ? 'Not done. ' : ''}${still && `No news for ${still}. `}`, from = here ? '' : go.names(a.title)
  const words = go.names(a.words) || 'A picture or a file', what = closed ? 'Still open' : 'Done'
  return (
    <div className="today-row asked-row" data-row-action="">
      <button className="today-main" onClick={() => go.jump(a)}>
        <i className={`st ${dot}`} aria-hidden="true" />
        <span className="today-head"><span className="asked-words" dir="auto">{words}</span><span className="today-time num">{time}</span></span>
        {note && <span className="asked-note" dir="auto">{go.names(note)}</span>}
        {(about || from) && <span className="asked-from"><Led lead={about} text={from} /></span>}
      </button>
      <button className="icon-button asked-settle" disabled={busy} aria-label={`${what}: ${words}`} title={what} onClick={() => go.settle(a, closed ? 'open' : 'done')}><Icon name={closed ? 'undo' : 'tick'} /></button>
    </div>
  )
})

/** What he asked in one thread, from its menu. */
export function AskedPanel({ thread, onClose, onJump }: { thread: string; onClose: () => void; onJump: Jump }) {
  return <Panel title="What you asked" icon="check" onClose={onClose}><div className="panel-body"><AskedBody thread={thread} onOpen={onClose} onJump={onJump} /></div></Panel>
}

export function AskedBody({ thread, onOpen, onJump }: { thread?: string; onOpen: (id: string) => void; onJump: Jump }) {
  drawn('asked')
  const { again, ...told } = useAsks(thread), { reply, earlier, failed, away } = useStill({ ...told, away: useAwaySaid() }), fleet = useFleet().machines
  const users = useStore((d) => d.state?.users), named = useStore((d) => nameVersion(d.state))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const names = useCallback((text: string) => plain(text), [users, named])
  const [query, setQuery] = useState(''), [all, setAll] = useState<Record<string, boolean>>({})
  // His own word on one: it stays where it stands until the list is opened again, so that nothing moves under his finger.
  const [settled, setSettled] = useState<Record<string, Ask>>({}), [busy, setBusy] = useState<string | null>(null)
  const settle = useCallback(async (a: Ask, state: 'done' | 'open') => {
    setBusy(idOf(a))
    try {
      const { ask } = await call<{ ask: Ask }>(`/client/asks/${encodeURIComponent(a.machine)}/${encodeURIComponent(a.id)}`, { method: 'POST', json: { state } })
      setSettled((was) => ({ ...was, [idOf(a)]: ask }))
    } catch (e) { store.fail(e) } finally { setBusy(null) }
  }, [])
  const stable = useStable({ jump: (a: Ask) => (a.message_id ? onJump(a.thread, a.message_id) : onOpen(a.thread)), settle: (a: Ask, state: 'done' | 'open') => void settle(a, state) })
  const go = useMemo<Go>(() => ({ ...stable, names }), [stable, names])

  if (!reply) return failed ? <NotLoaded reads={again} meanwhile={<div className="today"><Outlines of="ask" label="Loading what you asked" /></div>}>Couldn&apos;t load what you asked.</NotLoaded> : <div className="today"><Outlines of="ask" label="Loading what you asked" /></div>
  const want = query.trim().toLowerCase()
  // An empty list says nothing where the machine that has it did not tell.
  const isOff = (name: string) => fleet.some((m) => m.online === false && m.name.toLowerCase() === name.toLowerCase())
  const missing = reply.missing, inPart = missing.filter((name) => !isOff(name))
  const lacks = missing.length > 0 && `Something is missing: ${[...missing.filter(isOff).map(awayLine), ...(inPart.length ? [`${inPart.map(machineName).join(', ')} did not answer in full`] : [])].join(', ')}.`
  const untold = missing.length > 0 && (thread !== undefined || fleet.every((m) => m.online === null || missing.some((name) => name.toLowerCase() === m.name.toLowerCase())))
  const list = narrowed(reply.asks.filter((a) => !trivial(a)), want, (a) => ({ names: [names(a.words), a.note, names(a.title)], also: `${names(a.words)} ${a.note ?? ''} ${names(a.title)}` }))
  return (
    <div className="today asked">
      {failed && <NotLoaded line reads={again} meanwhile={null}>Couldn&apos;t load what you asked.</NotLoaded>}
      {reply.asks.length > SHOWN && <label className="asked-find"><Icon name="search" size={16} /><input dir="auto" type="search" className="settings-input" placeholder="Find what you asked" aria-label="Find what you asked" value={query} onChange={(e) => setQuery(e.target.value)} /></label>}
      <div className={earlier || away ? 'earlier' : undefined} inert={earlier}>
        {GROUPS.map(({ title, dot, of }) => {
          const rows = list.filter((a) => of.includes(a.state)).sort((a, b) => (of.includes('done') ? b.changed - a.changed : b.at - a.at))
          const open = all[title] || !!want
          return rows.length > 0 && <section key={title} aria-label={title}>
            <h3 className="db-list-head" data-waits={dot === 'waiting' ? '' : undefined}>{title} <span className="num">{rows.length}</span></h3>
            <div className="db-card">{(open ? rows : rows.slice(0, SHOWN)).map((a) => { const now = settled[idOf(a)] ?? a; return <AskRow key={idOf(a)} a={now} note={a.note} said={now !== a} here={!!thread} dot={over(now) ? (now.state === 'done' ? 'done' : 'idle') : over(a) ? 'idle' : dot} busy={busy === idOf(a)} go={go} /> })}</div>
            {!want && rows.length > SHOWN && <button className="link-button today-all" onClick={() => setAll({ ...all, [title]: !open })}>{open ? 'Show fewer' : `Show ${rows.length - SHOWN} more`}</button>}
          </section>
        })}
      </div>
      {!list.length && (untold && !want ? <Empty icon="clock" title={missing.every(isOff) ? noneWhileAway('answers', missing.map(howAway)) : noneSaidYet('answers', missing.length)} />
        : <Empty done={!want && !missing.length} icon={want ? 'search' : 'check'} title={want ? 'Nothing like that' : 'Nothing open'}>{!want && (lacks || 'What you asked your agents shows here.')}</Empty>)}
      {lacks && (want || list.length > 0) && <p className="today-none">{lacks}</p>}
      {reply.more && <p className="today-none">There are more than fit here. The newest are shown.</p>}
    </div>
  )
}
