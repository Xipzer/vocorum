// "Ask agent" beside something that is wrong (a service, an old live copy): a filled-in message to the thread
// that looks after it. Both can be changed, and nothing goes out before Send.

import { useState } from 'react'
import { createPortal } from 'react-dom'
import { useDestinations } from './destinations.ts'
import { Icon } from './icons.tsx'
import { keptAt } from './kept.ts'
import { send } from './outbox.ts'
import { saySent } from './say-sent.ts'
import { SendButton } from './SendButton.tsx'
import { useSendChoice } from './SendWay.tsx'
import { below, DrawerClose, sessionActions, Sheet, type SheetAt } from './Sheet.tsx'
import { doesNow } from './background.ts'
import { store, useMachineName, useStore } from './store.ts'
import { FormError } from './ErrorNote.tsx'
import { because } from './failure.ts'
import { modOf } from './shortcut-keys.ts'
import { FINDS } from './keyboard-asks.ts'

export type Ask = {
  /** The threads that look after it, the likeliest first: the first he can write in is chosen. */
  threads: readonly string[]
  text: string
  /** Where the agent finds more, said under the message and sent with it. */
  read?: string
}

const show = (id: string) => () => sessionActions.openThread?.(id)

function To({ id, label, onChange }: { id: string; label: string; onChange: () => void }) {
  const session = useStore((d) => d.sessions[id])
  const machineName = useMachineName()
  const words = [session?.machine && `on ${machineName(session.machine)}`, session && doesNow(session)].filter(Boolean).join(', ')
  return (
    <button type="button" className="ask-to" onClick={onChange} aria-label={`To ${label}. Change`}>
      <Icon name="thread" size={16} />
      <b dir="auto">{label}</b>
      <span>{words}</span>
      <Icon name="chevron" size={16} />
    </button>
  )
}

function AskCard({ ask, finish }: { ask: Ask; finish: (run: () => void) => void }) {
  const [query, setQuery] = useState('')
  const everywhere = useDestinations('')
  const found = useDestinations(query)
  const own = useStore((d) => ask.threads.map((id) => d.state?.threads.find((t) => t.id === id)).find((t) => t && !t.thread_metadata?.archived)?.id ?? null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  // Closed before it went, the same question opens with his words.
  const [left] = useState(() => keptAt<string>(`ask:${ask.threads[0] ?? ''}:${ask.text}`))
  const [text, setText] = useState(left.get() || ask.text)
  // Each time it was not sent is said anew, also with the same words.
  const [error, setError] = useState({ words: '', time: 0 })
  const id = chosen ?? own
  const name = useStore((d) => d.state?.threads.find((t) => t.id === id)?.name ?? null)
  // A running agent is not interrupted by a question from here: it waits its turn, where its bot can hold it.
  const queue = useSendChoice(id ?? '')
  const rows = (query ? found : everywhere).filter((d) => d.thread)
  const go = () => {
    if (!id || !text.trim()) return
    const content = ask.read ? `${text.trim()}\n${ask.read}` : text.trim()
    const sent = send({ channelId: id, content, ...(queue && { delivery: 'queue' as const }) })
    if (!sent.saved) return setError(({ time }) => ({ words: sent.error, time: time + 1 }))
    left.drop()
    finish(() => saySent(sent.answer, name ?? 'the thread', queue, { label: 'Open', run: show(id) }))
  }
  if (picking || !id) return (
    <>
      <div className="ask-title">{id ? 'Ask another agent' : 'Ask an agent'}</div>
      <input dir="auto" {...FINDS} className="forward-search" value={query} data-autofocus placeholder="Find a thread" aria-label="Find a thread" onChange={(e) => setQuery(e.target.value)} />
      <div className="forward-list ask-list" role="listbox" aria-label="Threads">
        {rows.map(({ channel, label, parent }) => (
          <button type="button" key={channel.id} role="option" aria-selected={channel.id === id} className="forward-item" onClick={() => { setChosen(channel.id); setPicking(false) }}>
            <Icon name="thread" size={18} />
            <span className="forward-label" dir="auto">{label}</span>
            {parent && <span className="forward-sub" dir="auto">{parent}</span>}
          </button>
        ))}
        {!rows.length && <div className="switcher-empty">Nothing matches.</div>}
      </div>
    </>
  )
  return (
    <form className="ask-form" onSubmit={(e) => { e.preventDefault(); go() }}>
      <div className="ask-title">Ask an agent</div>
      <To id={id} label={name ?? 'Thread'} onChange={() => { setQuery(''); setPicking(true) }} />
      <textarea dir="auto" className="ask-text" value={text} rows={4} data-autofocus aria-label="Message" onChange={(e) => { setText(e.target.value); left.set(e.target.value) }}
        onKeyDown={(e) => { if (e.key === 'Enter' && modOf(e) && !e.repeat) { e.preventDefault(); go() } }} />
      {ask.read && <p className="ask-read"><Icon name="feed" size={16} />{ask.read}</p>}
      {queue && <p className="ask-read"><Icon name="clock" size={16} />It is running now, so this waits until it is done.</p>}
      <FormError key={error.time}>{error.words}</FormError>
      <div className="modal-footer">
        <button type="button" className="button" onClick={() => finish(() => {})}>Cancel</button>
        <SendButton disabled={!text.trim()} />
      </div>
    </form>
  )
}

/** What opens the card at a control, and the card itself. `ask` is what it held as it opened: an update behind the open card changes none of its words. */
export function useAskAgent() {
  const [open, setOpen] = useState<{ at: SheetAt; ask: Ask } | null>(null)
  return {
    ask: (ask: Ask, from: Element) => setOpen({ at: below(from), ask }),
    card: open && createPortal(
      <Sheet opening={open} onClose={() => setOpen(null)} spec={{ title: 'Ask an agent', at: open.at, tablet: true, groups: [], cardClass: 'ask-sheet', card: (finish) => (
        <><DrawerClose onClick={() => finish(() => {})} /><AskCard ask={open.ask} finish={finish} /></>
      ) }} />, document.body),
  }
}

export function AskButton({ onAsk }: { onAsk: (from: Element) => void }) {
  return (
    <button type="button" className="button ask-agent" aria-haspopup="dialog" onClick={(e) => onAsk(e.currentTarget)}>
      <Icon name="robot" size={16} /> Ask agent
    </button>
  )
}

/** The button and its card together. */
export function AskAgent({ ask }: { ask: () => Ask }) {
  const asking = useAskAgent()
  return <><AskButton onAsk={(from) => asking.ask(ask(), from)} />{asking.card}</>
}
