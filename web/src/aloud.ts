// What the app says to a screen reader by itself: what the agent of the open chat does next, what was sent, what a note over
// the page says. One voice for all of it, for two reasons. A reader hears words that come into a box it knows, and leaves out
// many a box that comes with its words already in it, as every note here does. And of several things at once each is said, in
// the order it came. A part whose words go through here has `aria-live="off"`, or they are said twice.
//
// Few and short: a thing that needs him, that has ended, that did not work, or that answers what he has just done. Never a
// step, a line that grows, a number that counts.

import { useEffect, useRef, type RefObject } from 'react'
import type { Component, Message } from './api.ts'
import type { Option } from './components.tsx'
import { inSentence } from './direction.ts'
import { runEnd, type Says } from './line-state.ts'
import { walk } from './mention-fold.ts'
import { askWords, carried, clock, displayName, lineWords, plain, saidIn, summary } from './text.ts'
import { effective } from './notify.ts'
import { onIncoming, store } from './store.ts'

// Long enough for any reader to have taken them; then nobody comes upon them at the end of the page.
const STAYS_MS = 5000
const SAME_MS = 1000
const MOST = 200
// A long answer is read inside its row, by its headings and lines.
const MOST_READ = 600

let box: HTMLElement | null = null
let last = { words: '', at: -Infinity }

/** In the page before there is anything to say. Beside the app: what lies over that (layers.ts) silences the app alone. */
export function installAloud() {
  const host = document.createElement('div')
  host.className = 'visually-hidden aloud'
  document.body.append(host)
  // In a tree of its own: what is only said is no second copy of the page's words to select, to copy or to come upon.
  box = document.createElement('div')
  box.setAttribute('aria-live', 'polite')
  box.setAttribute('aria-relevant', 'additions')
  host.attachShadow({ mode: 'closed' }).append(box)
  installElsewhere()
}

const short = (words: string) => (words.length > MOST ? `${words.slice(0, MOST).replace(/\s+\S*$/, '')}…` : words)

export function say(text: string) {
  const words = text.replace(/\s+/g, ' ').trim(), now = performance.now()
  // A page nobody looks at says nothing: what a reader kept of it would all come at once later.
  if (!box || !words || document.hidden || (last.words === words && now - last.at < SAME_MS)) return
  last = { words, at: now }
  const line = document.createElement('p')
  line.textContent = words
  box.append(line)
  window.setTimeout(() => line.remove(), STAYS_MS)
}

/** Said once as it comes, and again when the words change; `after` ms, for what is mostly over before that. */
export function useAloud(words: string | null, after = 0) {
  useEffect(() => {
    if (!words) return
    if (!after) return say(words)
    const timer = window.setTimeout(() => say(words), after)
    return () => window.clearTimeout(timer)
  }, [words, after])
}

/** The same, for a part that is there only while it is so. */
export function Aloud({ children, after }: { children: string; after?: number }) {
  useAloud(children, after)
  return null
}

/** Each ends once: a question has its own mark. */
const sentences = (all: string[]) => all.filter(Boolean).map((one, i, { length }) => (i === length - 1 || /[.!?…:]$/.test(one) ? one : `${one}.`)).join(' ')

const nameOf = (id: string) => plain(store.channel(id)?.name ?? '')
// The question that was last said of a chat: opened, it is said with the chat's name, not a second time by its line.
const asked = new Map<string, string>()
const question = (id: string) => {
  const session = store.data.sessions[id], ask = session?.state === 'waiting' ? session.ask : undefined
  const words = ask && plain(lineWords(askWords(ask) ?? '')).replace(/^Question:\s*/i, '')
  return ask && words ? { key: ask.messageId, in: saidIn(ask), words: short(words) } : null
}

// The chats on screen, each by the line over its message box. With two beside each other the one he is in speaks as the one he
// is in; the other is elsewhere, and says its name.
const lines = new Map<HTMLElement, string>()
const inReach = (el: HTMLElement) => el.isConnected && !el.closest('[aria-hidden=true], [inert]')
const CHAT = '.chat, .split-panel'
export function chatHere() {
  const seen = [...lines.keys()].filter(inReach)
  const el = seen.find((e) => e.closest(CHAT)?.contains(document.activeElement)) ?? seen.find((e) => !e.closest('.split-panel')) ?? seen[0]
  return el ? lines.get(el)! : null
}

// What agents do: what waits for him first, then what failed, then what is done. What comes at once is one sentence.
type News = 'ask' | 'failed' | 'done'
const GATHER_MS = 700
let news: Array<{ kind: News; id: string; words: string; of?: string }> = [], soon = 0
const MANY: Record<News, string> = { ask: 'agents need you', failed: 'agents failed', done: 'agents are done' }
const one = ({ kind, id, words }: (typeof news)[number]) => {
  const name = id === chatHere() ? '' : inSentence(nameOf(id))
  if (kind === 'ask') return name ? `${name} asks: ${words}` : `Asks: ${words}`
  return kind === 'failed' ? (name ? `${name} failed` : 'Failed') : name ? `${name} is done` : 'Done'
}
function tellNews(kind: News, id: string, words = '', of?: string) {
  news = [...news.filter((n) => n.id !== id), { kind, id, words, ...(of && { of }) }]
  soon ||= window.setTimeout(() => {
    const all = news, here = chatHere()
    news = []
    soon = 0
    const parts = (['ask', 'failed', 'done'] as const).flatMap((kind) => {
      const of = all.filter((n) => n.kind === kind), own = of.filter((n) => n.id === here), rest = of.filter((n) => n.id !== here)
      return [...own.map(one), ...(rest.length > 1 ? [`${rest.length} ${MANY[kind]}`] : rest.map(one))]
    })
    say(sentences(parts))
  }, GATHER_MS)
}
function tellQuestion(id: string) {
  const ask = question(id)
  if (!ask || [ask.key, ask.in].includes(asked.get(id))) return
  asked.set(id, ask.key)
  tellNews('ask', id, ask.words, ask.in)
}
/** What a note over the page has said is not said again as the question it is. */
export const noteSaid = (message: Message) => {
  asked.set(message.channel_id, message.id)
  news = news.filter((n) => n.kind !== 'ask' || n.of !== message.id)
}

// Whom he wrote to from this window: that one of them is done is news, of every other agent it is not.
const wroteTo = new Set<string>()
const quietOne = (id: string) => {
  const { state } = store.data, channel = store.channel(id)
  if (!state || !channel || state.user_status?.status === 'dnd') return true
  const { level, mutedUntil } = effective(state, channel)
  return Boolean(mutedUntil) || level === 'nothing'
}
function installElsewhere() {
  let was = store.data.sessions
  store.subscribe(() => {
    const now = store.data.sessions, before = was
    if (now === before) return
    was = now
    const here = chatHere()
    for (const id in now) {
      const a = before[id], b = now[id]!
      // Its own line says it of the chat he is in. What is only now heard of is no news.
      if (a === b || !a || id === here || quietOne(id)) continue
      if (b.state === 'waiting') { if (a.state !== 'waiting' || a.ask?.messageId !== b.ask?.messageId) tellQuestion(id) }
      else if (a.state !== 'busy' || b.state === 'busy') continue
      else if (runEnd(b) === 'failed') tellNews('failed', id)
      else if (runEnd(b) === 'done' && wroteTo.has(id)) tellNews('done', id)
    }
  })
}

/** What he chose of a message's buttons or menu, in the words it had there. */
export function chosenWords(components: Component[] | undefined, { customId, values }: { customId: string; values?: string[] }) {
  let words = ''
  walk(components, (c) => {
    if (c['custom_id'] !== customId) return
    words = values ? (c['options'] as Option[] | undefined ?? []).filter((o) => values.includes(o.value)).map((o) => o.label).join(', ') : c['label'] ?? c['emoji']?.name ?? ''
  })
  return words
}

/** A message as one line: who wrote it, what it says and carries, when. */
export function spokenMessage(message: Message, name: string, userName: (id: string) => string | null, channelName: (id: string) => string | null) {
  const words = summary(message, userName, channelName), files = message.content.trim() ? carried(message) : ''
  const cut = words.length > MOST_READ ? `${words.slice(0, MOST_READ).replace(/\s+\S*$/, '')}…` : words
  const all = [message.poll?.question.text, words === 'Message' && message.poll ? '' : cut, files].filter(Boolean).join(', ')
  return `${inSentence(name)}: ${all}${/[.!?…:]$/.test(all) ? '' : '.'} ${clock(message.timestamp)}`
}

/** Where he is now, once he has gone there: the name of the chat or page, its server where that is another, and what its agent does. */
export function usePlaceAloud(id: string | null, name: string, server: string) {
  const was = useRef<{ id: string | null; name: string; server: string } | null>(null)
  useEffect(() => {
    const before = was.current
    was.current = { id, name, server }
    // The first is the page's title, which a reader reads by itself; a new name for the same place is no new place.
    if (!before || (before.id === id && (id !== null || before.name === name))) return
    const ask = id ? question(id) : null, state = id ? store.data.sessions[id]?.state : undefined
    // Its own line may have had it already, a moment before.
    if (id && ask) { asked.set(id, ask.key); news = news.filter((n) => n.id !== id) }
    say(sentences([before.server === server || server === name ? name : `${name}, ${server}`, ask ? `Asks: ${ask.words}` : state === 'busy' ? 'Working' : state === 'failed' ? 'Failed' : '']))
  }, [id, name, server])
}

// What stands in the line itself: who is out of reach, and what did not go.
const AS_IT_STANDS = new Set<Says>(['lost', 'unheard', 'unsent'])

/** The line over the message box of a chat on screen, once for each thing: the agent works, asks, failed, is done. `ask`: its open question. */
export function useRunAloud(channelId: string, says: Says, line: RefObject<HTMLElement | null>, ask: string | null) {
  const told = useRef<Says | undefined>(undefined)
  useEffect(() => {
    const el = line.current!
    lines.set(el, channelId)
    return () => void lines.delete(el)
  }, [channelId])
  useEffect(() => {
    const before = told.current
    // How it ended is not known yet, or the chat has just been opened on it.
    if (says === 'ending' || says === before) return
    told.current = says
    if (before === undefined || !says || chatHere() !== channelId) return
    if (says === 'work') say('Working')
    else if (says === 'done' || says === 'failed') tellNews(says, channelId)
    else if (AS_IT_STANDS.has(says)) say(line.current?.textContent ?? '')
  }, [says])
  useEffect(() => { if (ask && chatHere() === channelId) tellQuestion(channelId) }, [channelId, ask])
  // What a person writes is said as it comes. An agent's words come in pieces and by the page: they are there to be read.
  useEffect(() => onIncoming((message) => {
    if (message.channel_id !== channelId) return
    if (message.author.id === store.data.state?.me.id) return void wroteTo.add(channelId)
    if (!message.author.bot && chatHere() === channelId) say(`${inSentence(displayName(message.author))}: ${short(summary(message))}`)
  }), [channelId])
}
