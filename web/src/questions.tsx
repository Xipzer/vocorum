// One agent asks the agent of another thread, and the answer comes back by itself (the hub's docs/questions.md). A quiet
// line in both chats says who asked whom, what, and how it stands. In the asked chat it is the question's own message. In
// the asking chat it stands at the chat's end for as long as it is open; the message that ends it then comes in its very
// place, with the answer under the line, so nothing there moves.

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react'
import type { Message } from './api.ts'
import { call } from './api.ts'
import { because } from './failure.ts'
import { Icon } from './icons.tsx'
import { goTo } from './layers.ts'
import type { MarkdownContext } from './markdown.tsx'
import { can, P } from './perms.ts'
import { store, useStore } from './store.ts'
import { fullStamp, headTime, plain } from './text.ts'
import { refold } from './unfold.ts'

type State = 'waits' | 'answering' | 'answered' | 'failed' | 'stopped'
type Question = {
  id: string; direction: 'asks' | 'is_asked'; other: { id: string; name: string; /** None: a friend's thread, by a pass. */ computer: string | null } | null; text: string; state: State
  for_person: boolean; asleep_until: number | null; asked_at: number; ended_at: number | null; reason?: string
}

const has = () => Boolean(store.data.state?.features?.includes('liaison-v1'))
const isOpen = (state?: State) => state === 'waits' || state === 'answering'

// --- What a message says of a question: the order beside its words, one computer's to another's.

type Note = { id: string; asks: boolean; /** The other thread. */ thread?: string; /** A friend whose agent asks by a pass: no thread that is here. */ friend?: string; /** How it ended; `answering` where it is only a word in between. */ state?: State; reason?: string; /** What was asked, as the message has it: enough where the hub's list no longer goes back so far. */ words: string }
const notes = new WeakMap<Message, Note | null>()
const PREFIX = 'kimaki-send-v2:'

function read(message: Message): Note | null {
  const footer = message.author.bot ? message.embeds?.find((e) => e.footer?.text?.startsWith(PREFIX))?.footer?.text : undefined
  if (!footer) return null
  try {
    const { question, asker, answers } = (JSON.parse(footer.slice(PREFIX.length)) as { options?: { question?: string; asker?: { thread?: string; name?: string }; answers?: { id: string; thread?: string; state?: State; reason?: string } } }).options ?? {}
    if (typeof question === 'string') return asker?.name && !asker.thread
      ? { id: question, asks: false, friend: asker.name, words: message.content.split('\n').filter((l) => l.startsWith('> ')).map((l) => l.slice(2)).join('\n') }
      : { id: question, asks: false, thread: asker?.thread, words: message.content }
    if (typeof answers?.id === 'string') return { id: answers.id, asks: true, thread: answers.thread, state: answers.state, reason: answers.reason, words: /"(.*)"/.exec(message.content.split('\n\n')[0]!)?.[1] ?? message.content }
  } catch { /* Words that only begin like it. */ }
  return null
}

export function questionNote(message: Message): Note | null {
  if (!has()) return null
  let note = notes.get(message)
  if (note === undefined) notes.set(message, (note = read(message)))
  return note
}
export const isAnswer = (message: Message) => questionNote(message)?.state === 'answered'

// An answer begins with whom it is from and what was asked, for the agent; the line above it says both here.
const answers = new WeakMap<Message, Message>()
export function answerAlone(message: Message): Message {
  if (!isAnswer(message)) return message
  let alone = answers.get(message)
  if (!alone) {
    answers.set(message, (alone = { ...message, content: message.content.slice(message.content.indexOf('\n\n') + 1).trimStart() }))
    notes.set(alone, questionNote(message))
  }
  return alone
}

// --- The hub's list for each chat on screen

const lists = new Map<string, Question[]>()
const shown = new Map<string, number>()
const reads = new Map<string, number>()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }

function load(thread: string) {
  const turn = (reads.get(thread) ?? 0) + 1
  reads.set(thread, turn)
  void call<{ questions: Question[] }>(`/client/channels/${thread}/questions`).then(({ questions }) => {
    if (reads.get(thread) !== turn) return
    lists.set(thread, questions)
    for (const listener of listeners) listener()
  }, () => { /* The next word of it, or the next connection, reads it again. A guest is not told. */ })
}
store.onEvent((type, data: { thread?: string }) => {
  if (type === 'RESYNC') {
    for (const thread of lists.keys()) if (!shown.has(thread)) lists.delete(thread)
    if (has()) for (const thread of shown.keys()) load(thread)
  } else if (type === 'THREAD_QUESTIONS' && data.thread) {
    if (shown.has(data.thread)) load(data.thread)
    else lists.delete(data.thread)
  }
})

function useQuestions(thread: string): Question[] | undefined {
  const on = useStore(has)
  const viewer = useStore((d) => d.viewerVersion)
  const kept = useRef(viewer)
  useEffect(() => {
    if (!on) return
    if (kept.current !== viewer) { kept.current = viewer; lists.clear() }
    shown.set(thread, (shown.get(thread) ?? 0) + 1)
    if (shown.get(thread) === 1) load(thread)
    return () => {
      const left = shown.get(thread)! - 1
      if (left) shown.set(thread, left)
      else shown.delete(thread)
    }
  }, [thread, on, viewer])
  return useSyncExternalStore(subscribe, () => (on ? lists.get(thread) : undefined))
}

// --- The line

const WHY: Record<string, [asking: string, asked: string]> = {
  person: ['somebody else wrote there', 'somebody else wrote here'],
  halted: ['that agent was stopped', 'this agent was stopped'],
  replaced: ['another message took its place', 'another message took its place'],
  error: ['its run failed', 'the run failed'],
  restart: ['a restart cut it off', 'a restart cut it off'],
  refused: ['its computer could not start it', 'this computer could not start it'],
  empty: ['it ended without words', 'it ended without words'],
  expired: ['nobody answered in time', 'nobody answered in time'],
  gone: ['that thread was deleted', 'this thread was deleted'],
  unshown: ['others read here who may not see it', 'others read there who may not see it'],
  unsaid: ['your friend did not answer, or the pass has ended', 'your friend did not answer, or the pass has ended'],
}

type LineProps = { thread: string; asks: boolean; question?: Question; note?: Note; words: string; at: string; ctx: MarkdownContext; onError: (e: unknown) => void }

function Line({ thread, asks, question, note, words, at, ctx, onError }: LineProps) {
  const known = useStore((d) => (note?.thread ? d.state?.threads.find((t) => t.id === note.thread)?.name : undefined))
  const other = question ? question.other : note?.thread && known ? { id: note.thread, name: known, computer: '' } : null
  const mayStop = useStore(() => can(P.SEND_MESSAGES_IN_THREADS, thread))
  const [stopping, setStopping] = useState(false)
  const [all, setAll] = useState(false)
  const [long, setLong] = useState(false)
  const text = useRef<HTMLSpanElement>(null)
  // An end stands in the message that brought it, before the list is read again.
  const state = isOpen(note?.state) ? question?.state : note?.state ?? question?.state
  useLayoutEffect(() => {
    const el = text.current
    if (!el || all) return
    // By half a line and more: a finger's room round the name reaches out of the words as well.
    const measure = () => setLong(el.scrollHeight - el.clientHeight > parseFloat(getComputedStyle(el).lineHeight) / 2)
    measure()
    const size = new ResizeObserver(measure)
    size.observe(el)
    return () => size.disconnect()
  }, [all, words])
  const name = plain(other?.name ?? '', ctx.userName, ctx.channelName) || 'another thread'
  const friends = other?.computer === null
  const who = other && !friends
    ? <a className="line-link" href={`#/c/${other.id}`} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); goTo(`#/c/${other.id}`) }}><strong>{name}</strong></a>
    : <strong>{asks ? name : note?.friend ? plain(note.friend, ctx.userName, ctx.channelName) : 'Another thread'}</strong>
  const stop = () => {
    setStopping(true)
    call(`/client/questions/${question!.id}/stop`, { method: 'POST' }).catch((e: Error) => { setStopping(false); onError(new Error(because('The question was not stopped.', e))) })
  }
  // Words longer than their room open by a press on them; marking some with a mouse is no press.
  const turn = () => { if (text.current && window.getSelection()?.isCollapsed !== false) refold(text.current, () => setAll(!all)) }
  const until = question?.asleep_until
  const why = WHY[note?.reason ?? question?.reason ?? '']
  const says: ReactNode = state === 'waits' ? 'waits'
    : state === 'answering' ? question?.for_person ? (friends ? 'waits for your friend' : asks ? 'waits for you there' : 'waits for you') : until && until > Date.now() ? `asleep until ${headTime(new Date(until).toISOString())}` : <><span className="working-dots" aria-hidden="true"><i /><i /><i /></span>answering</>
    : state === 'failed' ? `no answer${why ? `: ${why[asks ? 0 : 1]}` : ''}`
    : state
  return <>
    <Icon name="linked" size={20} />
    <span className="ask" data-state={state}>
      <span ref={text} className={`ask-words${all ? ' all' : ''}`}>{asks ? <>Asked {who}: </> : <>{who} asks: </>}<span dir="auto" {...(long || all ? { role: 'button', tabIndex: 0, 'aria-expanded': all, onClick: turn, onKeyDown: (e: KeyboardEvent) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ') && !e.repeat) { e.preventDefault(); turn() } } } : {})}>“{plain(words, ctx.userName, ctx.channelName)}”</span></span>
      <span className="ask-state">
        {says && <span className="ask-says" role="status">{says}</span>}
        {isOpen(state) && question && mayStop && <button className="line-link" disabled={stopping} aria-label={`Stop the question ${asks ? 'to' : 'from'} ${name}`} onClick={stop}><strong>Stop</strong></button>}
        <time className="message-time" dateTime={at} title={fullStamp(at)}>{headTime(at)}</time>
      </span>
    </span>
  </>
}

/** A message about a question, as its line. */
export function QuestionLine({ message, note, ctx, lit, onError }: { message: Message; note: Note; ctx: MarkdownContext; lit?: boolean; onError: (e: unknown) => void }) {
  const question = useQuestions(message.channel_id)?.find((q) => q.id === note.id)
  const line = <Line thread={message.channel_id} asks={note.asks} question={question} note={note} at={message.timestamp} ctx={ctx} onError={onError} words={question?.text ?? note.words} />
  if (note.state === 'answered') return <div className="ask-row">{line}</div>
  return <div id={`m-${message.id}`} className={`message system${lit ? ' highlight' : ''}`}>{line}</div>
}

const MOST = 3
/** What this chat's agent asked and still waits for, at the chat's end. `ended`: whose end is a message here already. */
export function OpenQuestions({ thread, ended, ctx, onError, follow }: { thread: string; ended: ReadonlySet<string>; ctx: MarkdownContext; onError: (e: unknown) => void; follow: { grew: () => void } }) {
  const open = useQuestions(thread)?.filter((q) => q.direction === 'asks' && isOpen(q.state) && !ended.has(q.id)).sort((a, b) => a.asked_at - b.asked_at) ?? []
  const [all, setAll] = useState(false)
  const rows = all ? open : open.slice(0, MOST)
  const lines = rows.map((q) => `${q.id} ${q.state}`).join()
  useLayoutEffect(() => { follow.grew() }, [follow, lines, open.length])
  return <>
    {rows.map((q) => <div key={q.id} className={`ask-row${rows.length > 1 ? ' several' : ''}`}><Line thread={thread} asks question={q} words={q.text} at={new Date(q.asked_at).toISOString()} ctx={ctx} onError={onError} /></div>)}
    {open.length > rows.length && <div className="ask-row"><button className="line-link" onClick={() => setAll(true)}><strong>{open.length - rows.length} more</strong></button></div>}
  </>
}
