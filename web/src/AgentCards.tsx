// A thread's agent, the first tab of the thread's page on a phone and an iPad (Panels.tsx AgentTab): what it does now, its model,
// how full its context is, the threads it works with and the pages it made. A computer has these where they belong: the message
// box, the thread's menu (agent-actions.tsx), Linked Sessions and the Workspace.
// Every part is known already or read once as this opens; what is not known is not shown.

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { SessionSummary } from './api.ts'
import { canWake, contextAction, lastFooter, wake } from './agent-actions.tsx'
import { asksHim, shownState } from './background.ts'
import { openItemInWorkspace, openWorkspace } from './board-route.ts'
import { sleepOf } from './busy-contract.ts'
import { cardGrows } from './card-grows.ts'
import { E } from './emoji.tsx'
import { isGuest } from './guests/frames.ts'
import { hubNow } from './hub-clock.ts'
import { Icon, type IconName } from './icons.tsx'
import { modelActions } from './ModelMenus.tsx'
import { selectedModel } from './models.ts'
import { ProviderMark } from './providers.tsx'
import { useRowsGlide } from './rows-glide.ts'
import { offersStop, stopOrSay } from './run-actions.tsx'
import { STATE_WORDS, stateName, stateWord } from './state-words.ts'
import { elapsedRun } from './run-clock.ts'
import { duration } from '../../src/duration.ts'
import { below, sessionActions, type SheetSpec } from './Sheet.tsx'
import { StopButton } from './StopButton.tsx'
import { agentIn, byId, sameValues, store, useLinkedSessions, useStore } from './store.ts'
import { fromTime, linkless, plain, shortAgo, untilTime } from './text.ts'
import { UsageBar } from './UsageBar.tsx'
import { useWorkspaceItems, type WorkspaceItem } from './workspace-items.ts'
import { useSleep } from './SendWay.tsx'
import { Beside, Wakes } from './Tally.tsx'
import { Said } from './Unheard.tsx'
import { lastHeard, wasDoing } from './unheard.ts'
import { useAgentBusy, useRowState } from './working.ts'
import { useMinutes, useRunStart } from './message-age.ts'
import { every } from './seconds.ts'

const LINKED = 4, PAGES = 3

/** Whether a thread has an agent. Until the sessions are read its place in the list says so, and nothing comes in late. */
export function hasAgent(d: typeof store.data, id: string) {
  const thread = d.state && byId(d.state.threads, id)
  return Boolean(thread && (d.sessions[id]?.machine || (!d.sessionsRead && !isGuest(d.state) && agentIn(d.state!, thread))))
}
export const useHasAgent = (id: string) => useStore((d) => hasAgent(d, id))

const words = (text: string | null | undefined) => (text ? linkless(text, (id) => store.channel(id)?.name ?? null) || null : null)

/** What the agent does now, in a line, what is known of it under that, and what can be done about it. */
function Now({ id, session, took, ended }: { id: string; session: SessionSummary; took?: string; ended?: number }) {
  const working = useAgentBusy(id) || session.state === 'busy', row = useRowState(id, session)
  const sleep = useSleep(id, working)
  const speaks = useStore(() => canWake(id))
  const card = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => (card.current ? cardGrows(card.current) : undefined), [])
  useRowsGlide(card)
  useMinutes(useRunStart(working ? session : undefined))
  const run = elapsedRun(session)
  const last = ended ?? session.activity?.ended?.at ?? null
  const rest = last ? `Last run ${[took, `ended ${fromTime(last)}`].filter(Boolean).join(', ')}` : null
  // As its row has it: what it asks says more than that it works.
  const state = shownState(session, row === 'waiting' ? row : working ? 'busy' : row)
  const [title, under]: [ReactNode, ReactNode] = state === 'busy' ? [run !== null && run >= 60_000 ? `Working for ${duration(run, 'minute')}` : 'Working', words(session.lastStep)]
    : state === 'waiting' ? [STATE_WORDS.waiting, words(asksHim(session)?.replace(/^\s*question:\s*/i, ''))]
      : state === 'failed' ? [stateName(state, session), words(session.error)]
        : state === 'unheard' ? [<Said state={state}>{wasDoing(session)}</Said>, lastHeard(session)?.replace('l', 'L')]
        : state === 'background' ? [STATE_WORDS.background, <><Beside session={session} />{sleep && <Wakes sleep={{ ...sleep, reason: words(sleep.reason) ?? '' }} why />}</>]
          : sleep ? [`Asleep until ${untilTime(sleep.until)}`, words(sleep.reason) ?? rest]
            : ['Idle', rest]
  return (
    <div ref={card} className="agent-card agent-now">
      <span className="agent-words">
        {sleep && (state === 'idle' || state === 'done') ? <Icon name="moon" size={16} className="agent-moon" /> : <i className={`st ${state}`} />}
        <b className="num">{title}</b>
        {under && <span className="agent-under" dir="auto">{under}</span>}
      </span>
      {working ? offersStop(session) && <StopButton onClick={() => stopOrSay(session)} />
        : sleep && speaks && !session.kept && <button className="button" onClick={() => wake(id)}>Wake</button>}
    </div>
  )
}

const signOf = (item: WorkspaceItem): IconName => item.form ? 'poll' : item.kind === 'site' ? 'link' : item.kind === 'email' ? 'mail' : item.kind === 'doc' ? 'file' : 'apps'

/** `mark`: a thread's dot at its start; it opens a thread, as a row of the list does, without a chevron. `sign`: what kind of thing it is. */
function Row({ mark, sign, name, value, onClick }: { mark?: ReactNode; sign?: IconName; name: ReactNode; value?: ReactNode; onClick: (e: React.MouseEvent<HTMLElement>) => void }) {
  return (
    <button className="agent-row" onClick={onClick}>
      {mark}
      {sign && <Icon name={sign} size={20} className="agent-sign" />}
      <span className="agent-name" dir="auto">{name}</span>
      {value && <span className="agent-value num">{value}</span>}
      {!mark && <Icon name="chevron" size={16} className="agent-go" />}
    </button>
  )
}

const FIRST = ['waiting', 'failed', 'busy', 'background']
const place = (state: string) => (FIRST.indexOf(state) + 1 || FIRST.length + 1)

export function AgentCards({ id, onOpen, onSheet }: { id: string; onOpen: (thread: string) => void; onSheet: (spec: SheetSpec) => void }) {
  const session = useStore((d) => d.sessions[id])
  const { used, took, ended } = useStore((d) => lastFooter(d.messages[id]?.list), sameValues)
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
  // Its sheet drops from what he pressed.
  const from = (e: React.MouseEvent<HTMLElement>) => { const at = below(e.currentTarget); return (spec: SheetSpec) => onSheet({ ...spec, at }) }
  const with_ = (links ?? []).flatMap((link) => {
    const thread = threads?.find((t) => t.id === link.id)
    if (!thread) return []
    const s = linked[link.id], shown = shownState(s, undefined, link.id), state = shown === 'done' ? 'idle' : shown, asleep = (sleepOf(s)?.until ?? 0) > hubNow()
    return [{ id: link.id, name: plain(thread.name ?? ''), state, says: state === 'idle' ? (asleep ? 'asleep' : 'quiet') : stateWord(state, s), last: Date.parse(link.last) || 0 }]
  }).sort((a, b) => place(a.state) - place(b.state) || b.last - a.last)
  const pages = [...items].sort((a, b) => b.updated_at.localeCompare(a.updated_at))
  return (
    <>
      <Now id={id} session={session} took={took} ended={ended} />
      <div className="agent-card">
        {modelActions(id, model, () => {}).map((action, i) => (
          <Row key={action.label} name={action.label} value={i === 0 && model && action.sub ? <><ProviderMark model={model} size={14} decorative />{action.sub}</> : action.sub} onClick={(e) => modelActions(id, model, from(e))[i]?.run()} />
        ))}
        {used !== undefined && contextAction(id, () => {}).map(({ label, value, disabled }) => (
          <div key={label} className="agent-row agent-context">
            <span className="agent-name" dir="auto">{label}</span>
            <span className="agent-value num">{value}</span>
            {!disabled && <button className="button" onClick={(e) => contextAction(id, from(e))[0]?.run()}>Compact</button>}
            <UsageBar value={used} measure="context" label="Context in use" />
          </div>
        ))}
      </div>
      {with_.length > 0 && <>
        <div className="panel-section">Works with</div>
        <div className="agent-card">
          {with_.slice(0, LINKED).map((l) => <Row key={l.id} mark={<i className={`st ${l.state}`} />} name={<E>{l.name}</E>} value={<Said state={l.state}>{l.says}</Said>} onClick={() => onOpen(l.id)} />)}
          {with_.length > LINKED && <Row name={`All ${with_.length}`} onClick={() => sessionActions.links?.(id)} />}
        </div>
      </>}
      {pages.length > 0 && <>
        <div className="panel-section">Its pages</div>
        <div className="agent-card">
          {pages.slice(0, PAGES).map((item) => <Row key={item.id} sign={signOf(item)} name={<E>{item.title}</E>} value={shortAgo(item.updated_at)} onClick={() => openItemInWorkspace(id, item.id, item.v)} />)}
          {pages.length > PAGES && <Row name={`All ${pages.length}`} onClick={() => openWorkspace(id)} />}
        </div>
      </>}
    </>
  )
}
