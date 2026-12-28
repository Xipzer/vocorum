// Many threads at once, from a server's or a channel's menu: the ones whose run stopped go on, one message
// goes to several, and the old ones are closed. Which threads is picked for him (pick-threads.ts) and each can
// be left out. Closing deletes nothing and has an Undo (thread-bulk.ts); a message says for each thread
// whether it arrived (many-send.ts).

import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { api, type Channel } from './api.ts'
import { SelectMenu } from './components.tsx'
import { Outlines } from './Outlines.tsx'
import { Dialog } from './Dialog.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { Icon } from './icons.tsx'
import { useKept } from './kept.ts'
import { goTo } from './layers.ts'
import { continueMany, sendToMany, type Post } from './many-send.ts'
import { Check } from './Check.tsx'
import { allThreads, MANY, quietThreads, stoppedThreads, takesMessage, type Picked, type Scope, type Touched } from './pick-threads.ts'
import { message } from './SettingsKit.tsx'
import { useStore } from './store.ts'
import { closeThreads, threadsOf } from './thread-bulk.ts'
import { relative } from './time-format.ts'
import { inSentence, sideBySide } from './direction.ts'

const DAY = 86_400_000
const VIEWS = [
  { id: 'stopped', label: 'Stopped on an error', none: 'No thread has stopped on an error.' },
  { id: '7', label: 'Quiet for a week', none: 'No thread has been quiet for a week.' },
  { id: '30', label: 'Quiet for a month', none: 'No thread has been quiet for a month.' },
  { id: '90', label: 'Quiet for three months', none: 'No thread has been quiet for three months.' },
  { id: 'all', label: 'All open threads', none: 'No thread is open.' },
] as const
type View = (typeof VIEWS)[number]['id']

type Props = { scope: Scope; name: string; title: (thread: Channel) => string; current: string | null; onClose: () => void }

export function ManageThreads(props: Props) {
  const [sent, setSent] = useState<ReturnType<typeof sendToMany> | null>(null)
  return sent ? <Sent {...props} sent={sent} /> : <Pick {...props} onSend={(ids, text) => setSent(text === null ? continueMany(ids) : sendToMany(ids, text))} />
}

function Pick({ scope, name, title, current, onClose, onSend }: Props & { onSend: (ids: string[], text: string | null) => void }) {
  const [touched, setTouched] = useState<Touched | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [picked, setPicked] = useState<View | null>(null)
  // Ticked the other way than the view begins: a view that picks begins with all, all threads with none.
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set())
  const [writing, setWriting] = useState(false)
  const draft = useKept(`many:${scope.channelId ?? scope.guildId}`, () => ({ text: '' }), null, (draft) => (draft.text.trim() ? draft : null))
  const [now] = useState(Date.now)
  const channels = useStore((d) => d.state?.channels)
  // Drawn again as threads start to work, are read or are closed elsewhere.
  useStore((d) => d.state?.threads); useStore((d) => d.sessions); useStore((d) => d.favourites); useStore((d) => d.seen)
  const read = () => {
    setError(null)
    api.threadsTouched().then(setTouched, (e) => setError(message(e)))
  }
  useEffect(read, [])
  const of = (view: View): Picked[] => !touched ? [] : view === 'stopped' ? stoppedThreads(scope, touched) : view === 'all' ? allThreads(scope, touched) : quietThreads(scope, touched, now - Number(view) * DAY, current)
  // With threads that stopped, those come first: they wait for him.
  const [first, setFirst] = useState<View>('30')
  useEffect(() => { if (touched && of('stopped').length) setFirst('stopped') }, [touched])
  const view = picked ?? first
  const list = of(view)
  const on = (id: string) => (view === 'all') === flipped.has(id)
  const ids = list.map((t) => t.thread.id).filter(on)
  const flip = (which: string[]) => setFlipped((was) => { const next = new Set(was); for (const id of which) if (!next.delete(id)) next.add(id); return next })
  const reached = ids.filter(takesMessage)
  const text = draft.value.text.trim()
  const post = (words: string | null) => { draft.cancel(); onSend(reached, words) }
  const submit = (close: () => void) => {
    if (writing) { if (text && reached.length) post(text) }
    else if (view === 'stopped') { if (reached.length) post(null) }
    else if (view !== 'all' && ids.length) { void closeThreads(ids); close() }
  }
  const write = <button type="button" className={`button${view === 'all' ? ' success' : ''}`} disabled={!reached.length} onClick={() => setWriting(true)}>Message…</button>
  return (
    <Dialog
      title={writing ? `Message ${threadsOf(reached.length)}` : MANY}
      sub={`in ${inSentence(name)}`}
      onClose={onClose}
      onSubmit={submit}
      footer={(close) => writing ? (
        <>
          <button type="button" className="button" onClick={() => setWriting(false)}>Back</button>
          <button type="submit" className="button success" disabled={!text || !reached.length}>Send to {threadsOf(reached.length)}</button>
        </>
      ) : (
        <>
          {view === 'all' && <button type="button" className="button" onClick={close}>Cancel</button>}
          {write}
          {view === 'stopped' && reached.length > 0 && <button type="submit" className="button success">Continue {threadsOf(reached.length)}</button>}
          {view !== 'stopped' && view !== 'all' && ids.length > 0 && <button type="submit" className="button success">Close {threadsOf(ids.length)}</button>}
        </>
      )}
    >
      {error !== null ? <NotLoaded reads={read} detail={error} meanwhile={<Outlines of="thread" label="Loading the threads" />}>Couldn't load the threads.</NotLoaded> : !touched ? <Outlines of="thread" label="Loading the threads" /> : writing ? (
        <label className="field">
          <span className="field-label">Message</span>
          <textarea dir="auto" rows={5} autoFocus value={draft.value.text} onChange={(e) => draft.change({ text: e.target.value })} />
          <span className="field-description">Each gets it once, a busy agent after its run.</span>
        </label>
      ) : (
        <>
          <div className="field">
            <span className="field-label">Show</span>
            <SelectMenu label="Show" min={1} max={1} picked={[view]} options={VIEWS.map((v) => ({ value: v.id, label: v.label, description: threadsOf(of(v.id).length) }))} onPick={([next]) => { setPicked(next as View); setFlipped(new Set()) }} />
            {view !== 'stopped' && view !== 'all' && <span className="field-description">Leaves out unread ones, favourites and agents not finished yet. Closing keeps the messages.</span>}
          </div>
          {list.length ? (
            <div className="settings-radios many-threads" role="group" aria-label="Threads">
              <Check label={ids.length === list.length ? `All ${list.length} selected` : `${ids.length} of ${list.length} selected`} checked={ids.length === list.length} onChange={() => flip(ids.length === list.length ? ids : list.map((t) => t.thread.id).filter((id) => !on(id)))} />
              {list.map((t) => <Check key={t.thread.id} label={title(t.thread)} note={sideBySide([!scope.channelId && where(t.thread, channels), t.why ?? relative(t.at)])} checked={on(t.thread.id)} onChange={() => flip([t.thread.id])} />)}
            </div>
          ) : <p className="field-description">{VIEWS.find((v) => v.id === view)!.none}</p>}
        </>
      )}
    </Dialog>
  )
}

const where = (thread: Channel, channels: Channel[] | undefined) => { const c = channels?.find((x) => x.id === thread.parent_id); return c && `#${c.name}` }

const SAYS: Record<Post['state'], string> = { sending: 'Sending', arrived: 'Arrived', queued: 'Arrived, waits for the run to end', failed: 'Not sent' }
const GOES: Partial<typeof SAYS> = { sending: 'Waiting its turn', arrived: 'Continued', failed: 'Not continued' }
const MARK: Record<Post['state'], ReactNode> = { sending: <span className="many-wait" />, arrived: <Icon name="check" size={20} />, queued: <Icon name="clock" size={20} />, failed: <Icon name="error" size={20} /> }

function Sent({ name, title, onClose, sent }: Props & { sent: ReturnType<typeof sendToMany> }) {
  const posts = useSyncExternalStore(sent.watch, sent.posts)
  const threads = useStore((d) => d.state?.threads)
  const names = useMemo(() => new Map(threads?.map((t) => [t.id, title(t)])), [threads, title])
  const count = (...states: Post['state'][]) => posts.filter((p) => states.includes(p.state)).length
  const left = count('sending')
  return (
    <Dialog title={sent.kind === 'continue' ? left ? `Continuing ${threadsOf(posts.length)}` : `Continued ${count('arrived', 'queued')} of ${threadsOf(posts.length)}` : left ? `Sending to ${threadsOf(posts.length)}` : `Sent to ${count('arrived', 'queued')} of ${threadsOf(posts.length)}`} sub={`in ${inSentence(name)}`} onClose={onClose}
      footer={(close) => <button type="button" className="button success" onClick={close}>Done</button>}>
      <ul className="many-posts" aria-label="Threads" aria-live="polite">
        {posts.map((p) => (
          <li key={p.id} data-state={p.state}>
            {MARK[p.state]}
            <button type="button" className="settings-radio-text" onClick={() => { goTo(`#/c/${p.id}`); onClose() }}>
              <span>{names.get(p.id) ?? 'A thread'}</span>
              <small>{(sent.kind === 'continue' && GOES[p.state]) || SAYS[p.state]}{p.why ? `. ${p.why}` : ''}</small>
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  )
}
