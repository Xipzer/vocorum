// A thread's agent, in an area of its own (Panels.tsx AgentPanel): what it does now, its model, how full its context is, the
// threads it works with and the pages it made.
// Every part is known already or read once as this opens; what is not known is not shown.

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { api, botAnswered, type Message, type SessionSummary } from './api.ts'
import { footerRun } from '../../src/thread-model.ts'
import { shownState } from './background.ts'
import { openItemInWorkspace, openWorkspace } from './board-route.ts'
import { sleepOf } from './busy-contract.ts'
import { cardGrows } from './card-grows.ts'
import { E } from './emoji.tsx'
import { isGuest } from './guests/frames.ts'
import { Icon } from './icons.tsx'
import { modelActions } from './ModelMenus.tsx'
import { selectedModel } from './models.ts'
import { orNotDone } from './writes.ts'
import { send, unreached } from './outbox.ts'
import { canSend } from './perms.ts'
import { useRowsGlide } from './rows-glide.ts'
import { stopOrSay, supportsStop } from './run-actions.tsx'
import { STATE_WORDS, stateWord } from './state-words.ts'
import { elapsedRun } from './run-clock.ts'
import { duration } from '../../src/duration.ts'
import { ago } from './SettingsKit.tsx'
import { below, sessionActions, type SheetSpec } from './Sheet.tsx'
import { agentIn, byId, store, useLinkedSessions, useStore } from './store.ts'
import { askWords, fromTime, linkless, plain, untilTime } from './text.ts'
import { UsageBar } from './UsageBar.tsx'
import { useWorkspaceItems } from './workspace-items.ts'
import { useSleep } from './SendWay.tsx'
import { Beside, Wakes } from './Tally.tsx'
import { useAgentBusy } from './working.ts'
import { waitsToRetry } from './retrying.ts'
import { every } from './seconds.ts'

const LINKED = 4, PAGES = 3
const WAKE = 'Wake up and go on.'

/** Whether a thread has an agent. Until the sessions are read its place in the list says so, and nothing comes in late. */
export function hasAgent(d: typeof store.data, id: string) {
  const thread = d.state && byId(d.state.threads, id)
  return Boolean(thread && (d.sessions[id]?.machine || (!d.sessionsRead && !isGuest(d.state) && agentIn(d.state!, thread))))
}
export const useHasAgent = (id: string) => useStore((d) => hasAgent(d, id))

/** What the newest run footer in sight says: the share of the context in use, and how long the run took. */
function lastFooter(list: Message[] | undefined) {
  for (let i = (list?.length ?? 0) - 1; i >= 0; i--) {
    const m = list![i]!, run = m.author.bot ? footerRun(m.content) : null
    if (run) return `${run.used ?? ''}|${run.took}|${Date.parse(m.timestamp)}`
  }
  return ''
}

const words = (text: string | null | undefined) => (text ? linkless(text, (id) => store.channel(id)?.name ?? null) || null : null)

/** What the agent does now, in a line, what is known of it under that, and what can be done about it. */
function Now({ id, session, took, ended }: { id: string; session: SessionSummary; took: string | null; ended: number | null }) {
  const working = useAgentBusy(id) || session.state === 'busy'
  const sleep = useSleep(id, working)
  const speaks = useStore((d) => { const channel = d.state?.threads.find((t) => t.id === id); return Boolean(channel && canSend(channel) && !isGuest(d.state)) })
  const card = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => (card.current ? cardGrows(card.current) : undefined), [])
  useRowsGlide(card)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!working) return
    return every(30_000, () => tick((n) => n + 1))
  }, [working])
  const run = elapsedRun(session)
  const last = ended ?? session.activity?.ended?.at ?? null
  const rest = last ? `Last run ${[took, `ended ${fromTime(last)}`].filter(Boolean).join(', ')}` : null
  const state = working ? 'busy' : shownState(session)
  const [title, under]: [string, ReactNode] = state === 'busy' ? [run !== null && run >= 60_000 ? `Working for ${duration(run, 'minute')}` : 'Working', words(session.lastStep)]
    : state === 'waiting' ? [STATE_WORDS.waiting, words(askWords(session.ask)?.replace(/^\s*question:\s*/i, ''))]
      : state === 'failed' ? [waitsToRetry(session) ? 'Waiting to retry' : 'Failed', words(session.error)]
        : state === 'background' ? [STATE_WORDS.background, <><Beside session={session} />{sleep && <Wakes sleep={{ ...sleep, reason: words(sleep.reason) ?? '' }} why />}</>]
          : sleep ? [`Asleep until ${untilTime(sleep.until)}`, words(sleep.reason) ?? rest]
            : ['Idle', rest]
  const wake = () => {
    const sent = send({ channelId: id, content: WAKE })
    if (!sent.saved) return void store.fail(sent.error)
    sent.answer.catch((e: Error) => { if (!unreached(e)) store.fail(e) })
  }
  return (
    <div ref={card} className="agent-card agent-now">
      <span className="agent-words">
        {sleep && (state === 'idle' || state === 'done') ? <Icon name="moon" size={16} className="agent-moon" /> : <i className={`st ${state}`} />}
        <b className="num">{title}</b>
        {under && <span className="agent-under">{under}</span>}
      </span>
      {working ? supportsStop(session) && <button className="button" onClick={() => stopOrSay(session)}>Stop</button>
        : sleep && speaks && <button className="button" onClick={wake}>Wake</button>}
    </div>
  )
}

/** `mark`: a thread's dot at its start; it opens a thread, as a row of the list does, without a chevron. */
function Row({ mark, name, value, onClick }: { mark?: ReactNode; name: ReactNode; value?: ReactNode; onClick: (e: React.MouseEvent<HTMLElement>) => void }) {
  return (
    <button className="agent-row" onClick={onClick}>
      {mark}
      <span className="agent-name">{name}</span>
      {value && <span className="agent-value num">{value}</span>}
      {!mark && <Icon name="chevron" size={16} className="agent-go" />}
    </button>
  )
}

const FIRST = ['waiting', 'failed', 'busy', 'background']
const place = (state: string) => (FIRST.indexOf(state) + 1 || FIRST.length + 1)

export function AgentCards({ id, onOpen, onSheet }: { id: string; onOpen: (thread: string) => void; onSheet: (spec: SheetSpec) => void }) {
  const session = useStore((d) => d.sessions[id])
  const [used, took, ended] = useStore((d) => lastFooter(d.messages[id]?.list)).split('|')
  const links = useStore((d) => d.linked[id])
  const linked = useLinkedSessions(id)
  const threads = useStore((d) => d.state?.threads)
  const items = useWorkspaceItems(id)
  const [checked, setChecked] = useState<{ of: SessionSummary['model']; model: SessionSummary['model'] }>()
  useEffect(() => { void store.loadLinks(id).catch(() => {}) }, [id])
  // The thread's own lines may be older than a switch made for its next run: its bot says what it is now.
  const said = session?.model
  useEffect(() => {
    let open = true
    void selectedModel(id).then((model) => { if (open && model) setChecked({ of: said, model }) }, () => {})
    return () => { open = false }
  }, [id, said])
  if (!session) return null
  const model = checked && checked.of === said ? checked.model : said
  const compacts = store.commandsFor(id).some((c) => c.name === 'compact')
  const compact = (e: React.MouseEvent<HTMLElement>) => onSheet({
    at: below(e.currentTarget), title: 'Compact the context?', confirm: true,
    subtitle: 'The agent goes on with a summary of this thread in place of all of it.',
    groups: [[{ label: 'Compact', icon: 'shrink', costly: true, run: () => void orNotDone(botAnswered(api.command(id, 'compact', [])), 'The context was not compacted.').catch((error) => store.fail(error)) }]],
  })
  const with_ = (links ?? []).flatMap((link) => {
    const thread = threads?.find((t) => t.id === link.id)
    if (!thread) return []
    const s = linked[link.id], shown = shownState(s), state = shown === 'done' ? 'idle' : shown, asleep = (sleepOf(s)?.until ?? 0) > Date.now()
    return [{ id: link.id, name: plain(thread.name ?? ''), state, says: state === 'idle' ? (asleep ? 'asleep' : 'quiet') : stateWord(state), last: Date.parse(link.last) || 0 }]
  }).sort((a, b) => place(a.state) - place(b.state) || b.last - a.last)
  const pages = [...items].sort((a, b) => b.updated_at.localeCompare(a.updated_at))
  return (
    <>
      <Now id={id} session={session} took={took || null} ended={ended ? Number(ended) : null} />
      <div className="agent-card">
        {modelActions(id, model, () => {}).map((action, i) => (
          <Row key={action.label} name={action.label} value={action.sub} onClick={(e) => {
            const at = below(e.currentTarget)
            modelActions(id, model, (spec) => onSheet({ ...spec, at }))[i]?.run()
          }} />
        ))}
        {used && (
          <div className="agent-row agent-context">
            <span className="agent-name">Context</span>
            <span className="agent-value num">{used}% used</span>
            {compacts && <button className="button" onClick={compact}>Compact</button>}
            <UsageBar value={Number(used)} label="Context in use" />
          </div>
        )}
      </div>
      {with_.length > 0 && <>
        <div className="panel-section">Works with</div>
        <div className="agent-card">
          {with_.slice(0, LINKED).map((l) => <Row key={l.id} mark={<i className={`st ${l.state}`} />} name={<E>{l.name}</E>} value={l.says} onClick={() => onOpen(l.id)} />)}
          {with_.length > LINKED && <Row name={`All ${with_.length}`} onClick={() => sessionActions.links?.(id)} />}
        </div>
      </>}
      {pages.length > 0 && <>
        <div className="panel-section">Its pages</div>
        <div className="agent-card">
          {pages.slice(0, PAGES).map((item) => <Row key={item.id} name={<E>{item.title}</E>} value={ago(item.updated_at)} onClick={() => openItemInWorkspace(id, item.id, item.v)} />)}
          {pages.length > PAGES && <Row name={`All ${pages.length}`} onClick={() => openWorkspace(id)} />}
        </div>
      </>}
    </>
  )
}
