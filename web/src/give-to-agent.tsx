// "Give to my agent…" in a thread's menu (R199): he points one of his agents at this thread. One card in the manner of
// Forward: the agents he writes to, the last one chosen, words that stand ready, and Send. So the usual case is the row
// and Send. What goes out is a message like any other, with the thread named in it; it leaves after UNDO_MS, or at once
// when he opens that chat or leaves the app, and until then Undo takes it back with its words.

import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { Channel, Guild, Message } from './api.ts'
import { clockSecs, Wave } from './Composer.tsx'
import { agentless } from './ConnectComputer.tsx'
import { UNDO_MS } from './deferred-delete.ts'
import { useDestinations } from './destinations.ts'
import { FormError } from './ErrorNote.tsx'
import { because } from './failure.ts'
import { isGuest } from './guests/frames.ts'
import { Icon } from './icons.tsx'
import { inputHub, inputOwner } from './input-owner.ts'
import { useLayer } from './layers.ts'
import { startsThreads } from './new-thread-model.ts'
import { nonceNow, send } from './outbox.ts'
import { saySent, sentTo } from './say-sent.ts'
import { can, P } from './perms.ts'
import { useRecorder } from './recorder.ts'
import { SendButton } from './SendButton.tsx'
import { useSendChoice } from './SendWay.tsx'
import { GuildMark } from './ServerRail.tsx'
import { DrawerClose, sessionActions, type SheetAction, type SheetAt, type SheetSpec } from './Sheet.tsx'
import { doesNow, shownState } from './background.ts'
import { agentIn, store, THREAD_TYPES, useMachineName, useStore } from './store.ts'
import { recentVisits } from './Switcher.tsx'
import { deliverVoice, discardVoice, keepVoice, offerBack } from './voice-outbox.ts'
import { heldKey, recordVoice, saveVoice, voiceFile, voiceKey, type VoiceDraft } from './voiceDraft.ts'
import { WaitLine } from './WaitRing.tsx'
import { refusesMessage } from './takes-message.ts'
import { headTime } from './text.ts'
import { snowflakeTime } from './thread-list.ts'
import { inSentence, sideBySide } from './direction.ts'

export const GIVE = 'Give to My Agent…'
const TITLE = 'Give to my agent'
// Tried with real agents on a made-up thread: with these they read it, say where it stands and what it means for
// their own work, and ask before they change a thing. "Go talk to this one" and "use what it did" also changed files and
// wrote to the other agent, which was in the middle of its work.
const READY = 'Read it and tell me in short where it stands and what matters for us here.'
const READY_NEW = 'Read it and tell me in short where it stands and what is still open.'

const isThread = (channel: Channel) => THREAD_TYPES.has(channel.type)
const placeOf = (id: string) => { const { state } = store.data; return state?.threads.find((t) => t.id === id) ?? state?.channels.find((c) => c.id === id) }
/** The computer whose agent answers here: in this thread, or in the project's channel with a new chat. Null where only people write. */
const agentOf = (channel: Channel) => agentIn(store.data.state, channel)
/** Its Kimaki reads threads of other computers too, and takes what is written beside a voice note (the hub's src/thread-reading.ts). */
const canMore = (by: Channel) => { const name = agentOf(by); return Boolean(store.data.machines?.find((m) => m.name === name)?.features?.includes('reads-threads')) }
/** An agent reads the threads of its own computer; those of another once its Kimaki can. */
const reads = (about: string, by: Channel) => {
  const thread = placeOf(about)
  return Boolean(thread) && (agentOf(thread!) === agentOf(by) || canMore(by))
}
const takes = (channel: Channel | undefined, about: string): channel is Channel =>
  Boolean(channel) && channel!.id !== about && !channel!.thread_metadata?.archived && !refusesMessage(channel!) && (isThread(channel!) || startsThreads(channel)) && agentOf(channel!) !== null

// What this device keeps of it, for each account.
const kept = (what: string) => { const { state } = store.data; return state && `give:${what}:${inputOwner(state)}` }
const read = <T,>(what: string, none: T): T => { const key = kept(what); try { return (key && JSON.parse(localStorage.getItem(key) ?? 'null') as T | null) || none } catch { return none } }
function keep(what: string, value: unknown) {
  const key = kept(what)
  try { if (key) { if (value) localStorage.setItem(key, JSON.stringify(value)); else localStorage.removeItem(key) } } catch { /* The next card then begins with what stands ready. */ }
}

// The threads he wrote in, the last first: heard while the app is open, from whichever device he wrote.
const RECENT = 6
store.onEvent((type, d: Message) => {
  if (type !== 'MESSAGE_CREATE' || !d || d.author?.id !== store.data.state?.me.id) return
  const thread = placeOf(d.channel_id), was = read<string[]>('wrote', [])
  if (!thread || !isThread(thread) || was[0] === thread.id || agentOf(thread) === null) return
  keep('wrote', [thread.id, ...was.filter((id) => id !== thread.id)].slice(0, 12))
})
/** Those he gave to and wrote to, the last first, then those he looked at; what an agent there can read goes before what it cannot. */
function recents(about: string): string[] {
  const all = [...new Set([read<string>('to', ''), ...read<string[]>('wrote', []), ...recentVisits()])].map(placeOf).filter((c) => takes(c, about))
  return [...all.filter((c) => reads(about, c)), ...all.filter((c) => !reads(about, c))].slice(0, RECENT).map((c) => c.id)
}

// A voice note: the recording is on this device from its first second (recorder.ts), and stays there as an unsent one until it is sent or dropped.
type Note = { to: string; draft: VoiceDraft; seconds: number }
const notes = new Map<string, Note>()
const dropNote = (about: string) => {
  const note = notes.get(about)
  notes.delete(about)
  // One the microphone cut short stands in its chat too, as an unsent note.
  if (note) void (note.draft.reason ? discardVoice(note.draft.key) : saveVoice(note.draft.key, undefined, undefined, note.draft.nonce)).catch(() => {})
}
const boxOf = (to: string) => { const { state } = store.data; return state && voiceKey(inputHub(state), state.me.id, to) }

type Giving = { to: string; about: string; words: string; queue: boolean; /** Made as he presses Send: whichever window sends it, and however often, it is one message. */ nonce: string; note?: Note; /** The recorder may let go of its copy. */ done?: () => void }
/** As it is kept on this device: until when the window he pressed Send in holds it. */
type Held = Giving & { until: number }
let giving: { it: Giving; timer: number; viewer: () => boolean } | null = null
const show = (id: string) => ({ label: 'Open', run: () => { leave(); sessionActions.openThread?.(id) } })
const called = (id: string) => { const c = placeOf(id); return c ? isThread(c) ? c.name ?? 'the thread' : `a new chat in ${inSentence(`#${c.name}`)}` : 'the thread' }
function post({ to, about, words, queue, nonce, note, done }: Giving): string | null {
  const name = called(to)
  if (note) {
    // Whatever becomes of it stands in that chat, as with any voice note.
    void deliverVoice({ ...note.draft, words: `Look at <#${about}>.`, ...(queue && { delivery: 'queue' as const }) }).then((how) => { if (how === 'sent') sentTo(name, queue, show(to)) }).finally(done)
    return null
  }
  const sent = send({ channelId: to, content: `Look at <#${about}>.\n${words}`, ...(queue && { delivery: 'queue' as const }) }, undefined, nonce)
  if (!sent.saved) return sent.error
  saySent(sent.answer, name, queue, show(to))
  return null
}
/** What is held for Undo goes now. */
function leave() {
  if (!giving) return
  const { it, timer, viewer } = giving
  window.clearTimeout(timer)
  giving = null
  // Another account is signed in here now: his stays on this device, words and voice, for his own next start.
  if (!viewer()) return it.done?.()
  const failed = post(it)
  keep('held', null)
  if (failed) { keep(`words:${it.about}`, it.words); store.fail(because(`Not sent to ${called(it.to)}.`, new Error(failed))) }
}
/** An app put away may not run again for hours: it goes first. */
document.addEventListener('visibilitychange', () => { if (document.hidden) leave() })
window.addEventListener('pagehide', leave)
/** One the app was ended with. While its time runs it is another window's, which may still take it back. */
const LATE_MS = 1000
const stop = store.subscribe(() => {
  if (!store.data.state) return
  stop()
  const viewer = store.viewerGuard(), was = read<Held | null>('held', null)
  if (!was) return
  const mine = () => {
    const it = viewer() ? read<Held | null>('held', null) : null
    if (!it || it.nonce !== was.nonce || giving) return
    giving = { it: { ...it, nonce: it.nonce ?? nonceNow() }, timer: 0, viewer }
    leave()
  }
  const wait = Math.min((was.until ?? 0) - Date.now(), UNDO_MS) + LATE_MS
  if (wait > 0) window.setTimeout(mine, wait); else mine()
})
function give(gift: Omit<Giving, 'nonce'>) {
  leave()
  const it: Giving = { ...gift, nonce: nonceNow() }
  if (!it.note) keep('held', { ...it, until: Date.now() + UNDO_MS } satisfies Held)
  keep('to', it.to)
  keep(`words:${it.about}`, null)
  giving = { it, timer: window.setTimeout(leave, UNDO_MS), viewer: store.viewerGuard() }
  // Put away while the card was still closing.
  if (document.hidden) return leave()
  store.notice(`Sending to ${called(it.to)}`, { label: 'Undo', run: () => {
    if (giving?.it !== it) return
    window.clearTimeout(giving.timer)
    giving = null
    keep('held', null)
    if (it.note) { notes.set(it.about, it.note); it.done?.() }
    else if (it.words !== READY && it.words !== READY_NEW) keep(`words:${it.about}`, it.words)
    store.notice('Not sent.', undefined, { pill: true })
  } }, { also: show(it.to), going: true })
}

/** What tells an agent from another of its name: its channel, computer and state; and when it was last written in, where all that is the same. */
function Agent({ channel, about, on, pick, tab }: { channel: Channel; about: string; on: boolean; pick: () => void; tab: boolean }) {
  const machineName = useMachineName()
  const { state, sessions } = store.data
  const thread = isThread(channel), session = sessions[channel.id], machine = agentOf(channel)
  const guild = store.guilds().find((g) => g.id === channel.guild_id)
  const parent = thread ? state?.channels.find((c) => c.id === channel.parent_id)?.name : null
  const twin = thread && state!.threads.some((t) => t !== channel && t.name === channel.name && t.parent_id === channel.parent_id)
  const name = machine && machineName(machine), there = reads(about, channel)
  const words = there
    ? [thread ? parent && `#${parent}` : `#${channel.name}`, name, thread && doesNow(session), twin && headTime(new Date(snowflakeTime(store.last(channel.id) ?? channel.id)).toISOString())]
    : [`${inSentence(name)} can’t read this thread yet`]
  return (
    <button type="button" role="option" className={`give-row${on ? ' on' : ''}`} aria-selected={on} aria-disabled={!there || undefined} tabIndex={tab ? 0 : -1} onClick={() => there && pick()}>
      {guild && <GuildMark guild={guild} className="give-mark" />}
      <span className="give-named"><b dir="auto">{thread ? channel.name : 'New chat'}</b><span dir="auto">{sideBySide(words)}</span></span>
      <i className="give-dot" aria-hidden="true" />
    </button>
  )
}
function Step({ mark, name, under, onOpen, tab }: { mark: Guild | null; name: string; under?: string; onOpen: () => void; tab: boolean }) {
  return (
    <button type="button" role="option" aria-selected={false} className="give-row" tabIndex={tab ? 0 : -1} onClick={onOpen}>
      {mark ? <GuildMark guild={mark} className="give-mark" /> : <Icon name="hash" size={20} />}
      <span className="give-named"><b dir="auto">{name}</b>{under && <span dir="auto">{under}</span>}</span>
      <Icon name="chevron" size={16} />
    </button>
  )
}

function GiveCard({ about, finish }: { about: string; finish: (run: () => void) => void }) {
  const thread = useStore((d) => d.state?.threads.find((t) => t.id === about))
  const state = useStore((d) => d.state)
  useStore((d) => d.sessions)
  useStore((d) => d.machines)
  const [first, setFirst] = useState(() => recents(about))
  const [note, setNote] = useState(() => notes.get(about))
  const [to, setTo] = useState(() => note?.to ?? first.find((id) => reads(about, placeOf(id)!)) ?? null)
  const [query, setQuery] = useState('')
  const [at, setAt] = useState<{ guild: string | null; channel: string | null }>({ guild: null, channel: null })
  const [typed, setTyped] = useState<string | null>(() => read<string | null>(`words:${about}`, null))
  const [error, setError] = useState<string | null>(null)
  const list = useRef<HTMLDivElement>(null), box = useRef<HTMLDivElement>(null), card = useRef<HTMLFormElement>(null)
  const found = useDestinations(query)
  const queue = useSendChoice(to ?? '')
  const target = to ? placeOf(to) : undefined
  const words = typed ?? (target && !isThread(target) ? READY_NEW : READY)

  // The way by server, channel and thread: only what leads to an agent. With one server its channels stand there at once.
  const channels = useMemo(() => (state?.channels ?? []).filter((c) => c.type === 0 && agentOf(c) !== null), [state])
  const guilds = store.guilds().filter((g) => channels.some((c) => c.guild_id === g.id))
  const only = guilds.length === 1 ? guilds[0]!.id : null
  const guild = at.guild ?? only, channel = at.channel ? placeOf(at.channel) : undefined
  const back = at.channel ? { to: { guild: at.guild, channel: null }, says: `#${channel?.name}` } : at.guild ? { to: { guild: null, channel: null }, says: guilds.find((g) => g.id === at.guild)?.name ?? '' } : null

  const open = (next: typeof at) => { setAt(next); list.current?.scrollTo(0, 0); list.current?.focus({ preventScroll: true }) }
  // What he takes further in, or finds, stands first in the list he began at, chosen.
  const pick = (id: string) => {
    setTo(id)
    setError(null)
    if (!first.includes(id)) setFirst([id, ...first].slice(0, RECENT))
    if (query || back) { setQuery(''); open({ guild: null, channel: null }) }
  }
  // His voice in place of the words, where that agent's computer takes both in one message.
  const speaks = Boolean(target && takes(target, about) && canMore(target) && can(P.ATTACH_FILES, target.id))
  const lasted = useRef(0)
  const [recorder, rec] = useRecorder({
    journal: () => recordVoice(boxOf(to!)!, nonceNow(), () => setError('Could not save this recording on this device. Keep this window open.'), `Look at <#${about}>.`),
    // The recorder keeps its own copy until this has gone out or been taken back.
    onNote: (blob, nonce) => new Promise<void>((done) => {
      const spoken = { to: to!, draft: { key: heldKey(boxOf(to!)!, nonce), nonce, blob, name: voiceFile(blob) }, seconds: rec.seconds }
      finish(() => give({ to: to!, about, words: '', queue, note: spoken, done }))
    }),
    // Cut short, it is not sent: it stands in the card as one taken back does, to send or to drop.
    onLost: (blob, reason, nonce) => {
      const spoken = { to: to!, draft: { key: heldKey(boxOf(to!)!, nonce), nonce, blob, name: voiceFile(blob), reason, words: `Look at <#${about}>.` }, seconds: lasted.current }
      if (card.current?.isConnected) {
        notes.set(about, spoken)
        setNote(spoken)
        setError(reason)
      }
      return keepVoice(spoken.draft)
    },
    onDiscard: (back) => {
      showBack()
      if (!back) return
      const key = heldKey(boxOf(to!)!, back.nonce)
      offerBack(key, async () => {
        const { audio, reason } = await back.audio
        await bringBack({ to: to!, draft: { key, nonce: back.nonce, blob: audio, name: voiceFile(audio), words: `Look at <#${about}>.`, ...(reason && { reason }) }, seconds: Math.floor(back.seconds) })
      })
    },
    onTap: () => {}, onEmpty: () => showBack(), onError: setError, bin: () => undefined,
  })
  // While he speaks it waits: the card is that recording's, and so is the agent chosen in it.
  const showBack = () => {
    const was = notes.get(about)
    if (was && card.current?.isConnected && recorder.read().phase === 'idle') { setTo(was.to); setNote(was) }
  }
  const bringBack = (was: Note) => {
    notes.set(about, was)
    showBack()
    return was.draft.reason ? keepVoice(was.draft) : saveVoice(was.draft.key, was.draft)
  }
  const recording = rec.phase !== 'idle'
  // One cut short is told only after the recorder is idle again.
  if (rec.phase === 'locked') lasted.current = rec.seconds
  // The bar is as tall as the words it stands for: the card does not move under his thumb.
  const wordsHigh = useRef<number>(undefined)
  const go = () => {
    if (recording) return recorder.send({})
    if (!to || !(note || words.trim())) return
    if (!placeOf(to)) return setError('That chat is no longer there. Choose another.')
    if (note) { notes.delete(about); return finish(() => give({ to, about, words: '', queue, note })) }
    finish(() => give({ to, about, words: words.trim(), queue }))
  }
  // Over the card while it runs: Escape and Back drop the recording and not the card, Enter sends it.
  useLayer(recording, () => recorder.cancel(true), { key: (e) => {
    if (e.key !== 'Enter' || e.target instanceof HTMLButtonElement) return
    e.preventDefault()
    if (!e.repeat) recorder.send({})
  } })
  const type = (text: string) => { setTyped(text); keep(`words:${about}`, text) }

  const agents = (ids: Array<Channel | undefined>) => ids.filter((c) => takes(c, about))
  const shown = query ? agents(found.map((d) => d.channel))
    : at.channel ? agents([channel, ...(state?.threads ?? []).filter((t) => t.parent_id === at.channel).sort((a, b) => snowflakeTime(store.last(b.id) ?? b.id) - snowflakeTime(store.last(a.id) ?? a.id))])
      : back ? [] : agents(first.map(placeOf))
  const ways = query || at.channel ? [] : guild ? channels.filter((c) => c.guild_id === guild) : guilds
  const tab = Math.max(0, shown.findIndex((c) => c.id === to))
  // Up and down through the list; Enter takes the row it is on.
  const move = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    const rows = [...list.current!.querySelectorAll<HTMLElement>('.give-row')], i = rows.indexOf(document.activeElement as HTMLElement)
    e.preventDefault()
    rows[Math.min(rows.length - 1, Math.max(0, i + step))]?.focus()
  }
  // It grows to the longest list he has seen in it, and never shrinks under his finger.
  const tall = useRef(0)
  useLayoutEffect(() => {
    if (!box.current || !list.current) return
    const holds = list.current.scrollHeight + ((box.current.querySelector('.give-back') as HTMLElement | null)?.offsetHeight ?? 0)
    if (holds > tall.current) box.current.style.setProperty('--tall', `${tall.current = holds}px`)
  })
  if (!thread) return <p className="switcher-empty">This thread is no longer there.</p>
  return (
    <form ref={card} className="give-card" onSubmit={(e) => { e.preventDefault(); go() }}>
      <div className="give-head"><h2>{TITLE}</h2><p><Icon name="thread" size={16} /><span dir="auto">{thread.name}</span></p></div>
      <input dir="auto" className="forward-search" value={query} placeholder="Search" aria-label="Search agents" spellCheck={false} onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); const hit = shown.find((c) => reads(about, c)); if (query && hit && !e.repeat) pick(hit.id) } else move(e) }} />
      <div ref={box} className="give-pick" inert={recording || Boolean(note)}>
        {back && !query && <button type="button" className="give-back" aria-label={`Back from ${back.says}`} onClick={() => open(back.to)}><Icon name="backArrow" size={18} />{back.says}</button>}
        <div ref={list} className="give-list" role="listbox" aria-label="Which agent" tabIndex={-1} onKeyDown={move}>
          {shown.map((c, i) => <Agent key={c.id} channel={c} about={about} on={c.id === to} pick={() => pick(c.id)} tab={i === tab} />)}
          {ways.length > 0 && !back && shown.length > 0 && <p className="give-over" role="presentation">{guild ? 'Channels' : 'Servers'}</p>}
          {ways.map((w, i) => 'type' in w
            ? <Step key={w.id} mark={null} name={w.name ?? ''} tab={!shown.length && !i} onOpen={() => open({ guild: at.guild, channel: w.id })} />
            : <Step key={w.id} mark={w as Guild} name={w.name} tab={!shown.length && !i} onOpen={() => open({ guild: w.id, channel: null })} />)}
          {!shown.length && !ways.length && <div className="switcher-empty">Nothing matches.</div>}
        </div>
      </div>
      <FormError>{error}</FormError>
      <div className="give-foot">
        {recording || note ? (
          <div className="give-voice" style={{ minHeight: wordsHigh.current }} aria-busy={rec.phase === 'starting'}>
            <button type="button" className="icon-button" aria-label="Discard voice message" title={recording ? 'Discard (Esc)' : 'Discard'} onClick={() => { if (recording) recorder.cancel(true); else { offerBack(note!.draft.key, () => bringBack(note!)); dropNote(about); setNote(undefined); setError(null) } }}><Icon name="trash" /></button>
            <div className="recording-label">
              {recording ? <><span className="rec-dot" /><span className="num">{clockSecs(rec.seconds)}</span>{rec.phase === 'starting' ? <span className="subtext"><WaitLine>Preparing</WaitLine></span> : <Wave level={rec.level} />}</>
                : <><Icon name="mic" size={18} /><span>Voice note {clockSecs(note!.seconds)}</span></>}
            </div>
          </div>
        ) : <div className="give-box"><textarea dir="auto" className="give-words" value={words} rows={2} data-autofocus aria-label="What should it do?" onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!e.repeat) go() } }} />
          {speaks && <button type="button" className="icon-button" aria-label="Record Voice Message" title="Record Voice Message" onClick={(e) => { wordsHigh.current = e.currentTarget.parentElement!.offsetHeight; setError(null); recorder.start() }}><Icon name="mic" /></button>}
        </div>}
        <SendButton disabled={!to || !(recording || note || words.trim())} />
      </div>
      {queue && <p className="give-waits"><Icon name="clock" size={16} />{shownState(store.data.sessions[to!]) === 'unheard' ? 'It was working' : 'It is working'}. It gets this when it is done.</p>}
    </form>
  )
}

const giveSheet = (about: string, at: SheetAt): SheetSpec => ({ title: TITLE, at, tablet: true, groups: [], cardClass: 'give-sheet', card: (finish) => (
  <><DrawerClose onClick={() => finish(() => {})} /><GiveCard about={about} finish={finish} /></>
) })
export const giveAction = (thread: Channel, at: SheetAt, open: (spec: SheetSpec) => void): SheetAction[] =>
  agentOf(thread) === null || isGuest(store.data.state) || agentless(store.data) ? [] : [{ label: GIVE, icon: 'robot', leads: true, run: () => open(giveSheet(thread.id, at)) }]
