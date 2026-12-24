// "Ask agent" beside something that is wrong (a service, an old hub backup): a filled-in message to the thread
// that looks after it. Both can be changed, and nothing goes out before Send. And "Give to my agent…" in a thread's menu
// (give-to-agent.ts): the same card with that thread on top and his own words to write.

import { useState } from 'react'
import { createPortal } from 'react-dom'
import type { Channel } from './api.ts'
import { useDestinations } from './destinations.ts'
import { Icon } from './icons.tsx'
import { send, unreached } from './outbox.ts'
import { useSendChoice } from './SendWay.tsx'
import { startsThreads } from './new-thread-model.ts'
import { below, DrawerClose, sessionActions, Sheet, type SheetAt, type SheetSpec } from './Sheet.tsx'
import { machineOf, store, THREAD_TYPES, useMachineName, useStore } from './store.ts'
import { refusesMessage } from './takes-message.ts'
import { headTime } from './text.ts'
import { snowflakeTime } from './thread-list.ts'
import { FormError } from './ErrorNote.tsx'
import { because } from './failure.ts'

export type Ask = {
  /** The threads that look after it, the likeliest first: the first he can write in is chosen. */
  threads: readonly string[]
  text: string
  /** Where the agent finds more, said under the message and sent with it. */
  read?: string
  /** A thread he gives to an agent: said on top, and named in the message. */
  about?: string
}

/** A computer's agent answers here: in this thread, or in the project's channel with a new chat. One of people alone has none. */
export const hasAgent = (channel: Channel) => {
  const { state, sessions } = store.data
  if (machineOf(state, channel) !== null) return true
  return !THREAD_TYPES.has(channel.type) && Boolean(state?.threads.some((t) => t.parent_id === channel.id && sessions[t.id]?.machine))
}
const threadOf = (state: typeof store.data.state, id: string) => state?.threads.find((t) => t.id === id)
/** When it was last written in, for a thread that has another of its name in its channel: nothing else tells them apart. */
const toldApart = (d: typeof store.data, id: string) => {
  const thread = threadOf(d.state, id)
  return thread && d.state!.threads.some((t) => t !== thread && t.name === thread.name && t.parent_id === thread.parent_id)
    ? headTime(new Date(snowflakeTime(store.lasts[id] ?? id)).toISOString()) : null
}

const show = (id: string) => () => sessionActions.openThread?.(id)

const BUSY = { busy: 'running', waiting: 'waiting for you' } as Record<string, string>

/** A thread, or the channel a new chat begins in: its name, and under it what tells it from another of that name. */
function Named({ id, icon, here }: { id: string; icon: 'thread' | 'robot'; here?: boolean }) {
  const session = useStore((d) => d.sessions[id])
  const channel = useStore((d) => threadOf(d.state, id) ?? d.state?.channels.find((c) => c.id === id))
  const apart = useStore((d) => toldApart(d, id))
  const parent = useStore((d) => channel && THREAD_TYPES.has(channel.type) ? d.state?.channels.find((c) => c.id === channel.parent_id)?.name : null)
  const machineName = useMachineName()
  const fresh = channel && !THREAD_TYPES.has(channel.type)
  const words = fresh ? ['a new chat'] : [parent && `#${parent}`, session?.machine && machineName(session.machine), !here && session && (BUSY[session.state] ?? 'idle'), apart]
  return <><Icon name={icon} size={18} /><span className="ask-named"><b>{fresh ? `#${channel.name}` : channel?.name ?? 'Thread'}</b><span>{words.filter(Boolean).join(' · ')}</span></span></>
}

function AskCard({ ask, finish }: { ask: Ask; finish: (run: () => void) => void }) {
  const [query, setQuery] = useState('')
  const everywhere = useDestinations('')
  const found = useDestinations(query)
  const own = useStore((d) => ask.threads.filter((id) => id !== ask.about).map((id) => threadOf(d.state, id)).find((t) => t && !t.thread_metadata?.archived && !refusesMessage(t) && (!ask.about || hasAgent(t)))?.id ?? null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [text, setText] = useState(ask.text)
  const [error, setError] = useState<string | null>(null)
  const id = chosen ?? own
  const name = useStore((d) => threadOf(d.state, id ?? '')?.name ?? (id && `#${d.state?.channels.find((c) => c.id === id)?.name ?? ''}`))
  // A running agent is not interrupted by a question from here: it waits its turn, where its bot can hold it.
  const queue = useSendChoice(id ?? '')
  const rows = (query ? found : everywhere).filter((d) => ask.about ? d.channel.id !== ask.about && (d.thread || startsThreads(d.channel)) && hasAgent(d.channel) : d.thread)
  const go = () => {
    if (!id || !text.trim()) return
    const content = [ask.about && `Look at <#${ask.about}>.`, text.trim(), ask.read].filter(Boolean).join('\n')
    const sent = send({ channelId: id, content, ...(queue && { delivery: 'queue' as const }) })
    if (!sent.saved) return setError(sent.error)
    sent.answer.catch((e: Error) => { if (!unreached(e)) store.fail(because(`Not sent to ${name}.`, e), { action: { label: 'Open', run: show(id) } }) })
    finish(() => store.notice(queue ? `${name} gets it after its current run.` : `Sent to ${name}.`, { label: 'Open', run: show(id) }))
  }
  if (picking || !id) return (
    <>
      <div className="ask-title">{ask.about ? 'Which agent' : id ? 'Ask another agent' : 'Ask an agent'}</div>
      <input className="forward-search" value={query} data-autofocus placeholder="Find a thread" aria-label="Find a thread" spellCheck={false} onChange={(e) => setQuery(e.target.value)} />
      <div className="forward-list ask-list" role="listbox" aria-label="Threads">
        {rows.map(({ channel, label, parent, thread }) => {
          const under = thread ? [parent, toldApart(store.data, channel.id)].filter(Boolean).join(' · ') : 'New chat'
          return (
          <button type="button" key={channel.id} role="option" aria-selected={channel.id === id} className="forward-item" onClick={() => { setChosen(channel.id); setPicking(false) }}>
            <Icon name={thread ? 'thread' : 'plus'} size={18} />
            <span className="forward-label">{thread ? label : `#${label}`}</span>
            {under && <span className="forward-sub">{under}</span>}
          </button>
          )
        })}
        {!rows.length && <div className="switcher-empty">Nothing matches.</div>}
      </div>
    </>
  )
  return (
    <form className="ask-form" onSubmit={(e) => { e.preventDefault(); go() }}>
      <div className="ask-title">{ask.about ? 'Give to my agent' : 'Ask an agent'}</div>
      {ask.about && <><p className="ask-over">This thread</p><div className="ask-to"><Named id={ask.about} icon="thread" here /></div><p className="ask-over">Which agent</p></>}
      <button type="button" className="ask-to" onClick={() => { setQuery(''); setPicking(true) }} aria-label={`To ${name ?? 'Thread'}. Change`}><Named id={id} icon="robot" /><Icon name="chevron" size={16} /></button>
      {ask.about && <p className="ask-over">What should it do?</p>}
      <textarea className="ask-text" value={text} rows={ask.about ? 3 : 4} data-autofocus aria-label={ask.about ? 'What should it do?' : 'Message'} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.repeat) { e.preventDefault(); go() } }} />
      {ask.read && <p className="ask-read"><Icon name="feed" size={16} />{ask.read}</p>}
      {queue && <p className="ask-read"><Icon name="clock" size={16} />It is running now, so this waits until it is done.</p>}
      <FormError>{error}</FormError>
      <div className="ask-acts">
        <button type="button" className="button medium" onClick={() => finish(() => {})}>Cancel</button>
        <button type="submit" className="button primary medium" disabled={!text.trim()}>Send</button>
      </div>
    </form>
  )
}

/** The card as a sheet's spec: beside where it was asked for on a computer, a sheet on touch. */
export const askSheet = (ask: Ask, at: SheetAt): SheetSpec => ({ title: ask.about ? 'Give to my agent' : 'Ask an agent', at, tablet: true, groups: [], cardClass: 'ask-sheet', card: (finish) => (
  <><DrawerClose onClick={() => finish(() => {})} /><AskCard ask={ask} finish={finish} /></>
) })

/** What opens the card at a control, and the card itself. `ask` is what it held as it opened: an update behind the open card changes none of its words. */
export function useAskAgent() {
  const [open, setOpen] = useState<{ at: SheetAt; ask: Ask } | null>(null)
  return {
    ask: (ask: Ask, from: Element) => setOpen({ at: below(from), ask }),
    card: open && createPortal(
      <Sheet opening={open} onClose={() => setOpen(null)} spec={askSheet(open.ask, open.at)} />, document.body),
  }
}

export function AskButton({ onAsk }: { onAsk: (from: Element) => void }) {
  return (
    <button type="button" className="button small ask-agent" aria-haspopup="dialog" onClick={(e) => onAsk(e.currentTarget)}>
      <Icon name="robot" size={16} /> Ask agent
    </button>
  )
}

/** The button and its card together. */
export function AskAgent({ ask }: { ask: () => Ask }) {
  const asking = useAskAgent()
  return <><AskButton onAsk={(from) => asking.ask(ask(), from)} />{asking.card}</>
}
