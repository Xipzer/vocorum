// Docked chats: end-to-end encrypted, between this person's devices and one other person's, on two hubs. The app
// around the page holds the keys and the store (apps/desktop/src-tauri/src/dock.rs); here is only what it gives to show.
//
// Nothing said in a docked chat, no name in it and no code leaves this file's memory: not into localStorage, the
// caches, the outbox, a title of the window or an address. What is kept there are bare ids. It goes when the chats lock.

import { useSyncExternalStore } from 'react'
import { appCan, invoke } from '../native.ts'
import { store, useStore } from '../store.ts'
import type { Device, Dock, Invite, Kind, List, Message, Said } from './shapes.ts'

/** What stands over the page: one at a time. */
export type Ask = { kind: 'invite' } | { kind: 'accept' } | { kind: 'people'; dock: string } | { kind: 'undock' | 'repair' | 'forget'; dock: string } | { kind: 'anew' } | { kind: 'link'; url: string }

/** A message he deleted here while Undo stands: out of sight, and in the app's store until then. `due`: it goes as soon as the chats are open. */
type Leaving = { dock: string; id: string; at: number; due: boolean; sent: boolean; unsay: () => void }

type Data = {
  /** Null until the app has said. */
  open: boolean | null
  /** There is a store on this device. */
  made: boolean
  gone: boolean
  busy: boolean
  list: List | null
  said: Record<string, Said>
  picked: string | null
  digits: { digits: string; until: number; act: string | null } | null
  /** The hub is not answering the chats. */
  trouble: boolean
  ask: Ask | null
  error: string | null
  leaving: Leaving[]
}

const EMPTY: Data = { open: null, made: false, gone: false, busy: false, list: null, said: {}, picked: null, digits: null, trouble: false, ask: null, error: null, leaving: [] }
export const DOCK_ROUTE = 'x:docked'
export const OWN = 'own'

let data = EMPTY
const heard = new Set<() => void>()
const set = (next: Partial<Data>) => {
  data = { ...data, ...next }
  for (const l of heard) l()
}
export const useDock = <T>(pick: (d: Data) => T): T => useSyncExternalStore((l) => (heard.add(l), () => void heard.delete(l)), () => pick(data))

/** This app and this hub have them. */
export const useDocked = () => useStore((d) => d.state?.hub_owner === true && d.state.features?.includes('dock-v1') === true) && appCan('dock')

export const act = <T = null>(what: string, args: Record<string, unknown> = {}) => invoke<T>('dock_do', { what, with: args })

// The app gives a code of each failure (dock/codes.rs); these have words, everything else is "didn't work".
const WHY: Record<string, string> = {
  'not-confirmed': '',
  'hub-400': 'That is not a link to a docked chat.',
  'hub-410': 'That link was used already or has run out.',
  'hub-502': 'Their hub can’t be reached.',
  'hub-504': 'Their hub can’t be reached.',
  'hub-503': 'Docked chats are off on your hub.',
  'docks-off': 'Docked chats are off on your hub.',
  'hub-away': 'Your hub can’t be reached.',
  'other-hub-key': 'The docked chats on this device belong to another hub.',
  'bad-text': 'That is too long for one message.',
  'bad-label': 'That name can’t be used.',
  'busy': 'Finish the change that is under way first.',
  'no-confirmer': 'None of your other devices may confirm for this one yet.',
  'not-set-up': 'Set up docked chats on that device first.',
  'other-side-starts': 'The other person starts it.',
  'no-codes': 'Three codes with that device did not match. Sign it out and pair it again.',
}
export const said = (error: unknown, doing?: string) => {
  const code = (error as { code?: string } | null)?.code ?? ''
  // The hub's own no, by what he was doing: a link it does not take was used, or is over.
  return WHY[code] ?? (doing === 'accept' && code.startsWith('hub-4') ? WHY['hub-410']! : 'That didn’t work.')
}

let reading = 0
export async function refresh() {
  const turn = ++reading
  try {
    const list = await act<List>('list')
    if (turn !== reading || !data.open) return
    const mine = new Map(data.list?.docks.map((d) => [d.id, d.draft]))
    // What he is writing just now is newer here than there.
    const there = Object.fromEntries(Object.entries(data.said).filter(([id]) => list.docks.some((d) => d.id === id)))
    set({ said: there, list: { ...list, docks: list.docks.map((d) => (drafting.has(d.id) ? { ...d, draft: mine.get(d.id) ?? null } : d)) } })
    const id = data.picked
    if (id && id !== OWN && list.docks.some((d) => d.id === id)) await readSaid(id)
    for (const one of data.leaving) if (one.due) void leave(one)
  } catch {
    // Locked meanwhile, or the app is busy ending: its next news says what holds.
  }
}

// The newest page; older ones he has scrolled up to stay where they are.
const PAGE = 100
async function readSaid(id: string) {
  const now = await act<Said>('messages', { dock: id, limit: PAGE })
  if (!data.open) return
  const had = data.said[id], first = now.messages[0]
  const at = first && had ? had.messages.findIndex((m) => m.id === first.id) : -1
  const older = at > 0 ? had!.messages.slice(0, at) : []
  const lines = older.length ? [...had!.lines.filter((l) => l.at < first!.at), ...now.lines] : now.lines
  set({ said: { ...data.said, [id]: { messages: [...older, ...now.messages], lines, more: older.length ? had!.more : now.more } } })
}

const older = new Set<string>()
export async function readOlder(id: string) {
  const had = data.said[id]
  if (!had?.more || !had.messages.length || older.has(id)) return
  older.add(id)
  try {
    const page = await act<Said>('messages', { dock: id, before: had.messages[0]!.id, limit: PAGE })
    const now = data.said[id]
    if (data.open && now) set({ said: { ...data.said, [id]: { messages: [...page.messages, ...now.messages], lines: [...page.lines, ...now.lines], more: page.more } } })
  } catch {
    // Scrolling up asks again.
  } finally {
    older.delete(id)
  }
}

type News = { kind: 'changed' } | { kind: 'shut' } | { kind: 'digits'; digits: string | null; seconds: number | null; for: string | null } | { kind: 'line'; trouble: { code: string } | null }
function hear(news: News) {
  if (news.kind === 'shut') set({ ...EMPTY, open: false, made: true, picked: data.picked, leaving: data.leaving })
  else if (news.kind === 'digits') set({ digits: news.digits ? { digits: news.digits, until: Date.now() + (news.seconds ?? 120) * 1000, act: news.for } : null })
  else if (news.kind === 'line') set({ trouble: news.trouble !== null })
  else if (data.open) void refresh()
}

let watching: Promise<void> | null = null
/** Once per page: what the app says, and whether they are open. */
export const watch = () => watching ??= (async () => {
  const { Channel } = await import('@tauri-apps/api/core')
  const channel = new Channel<News>()
  channel.onmessage = hear
  await invoke('dock_watch', { channel })
  const { open, store: made } = await invoke<{ open: boolean; store: boolean }>('dock_state')
  set({ open, made })
  if (open) await refresh()
})().catch(() => { watching = null })

async function answered(ask: Promise<'open' | 'refused' | 'gone'>) {
  set({ busy: true, error: null })
  try {
    const answer = await ask
    set({ open: answer === 'open', gone: answer === 'gone', made: data.made || answer === 'open' })
    if (answer === 'open') await refresh()
    return answer === 'refused' ? null : answer === 'open'
  } catch (e) {
    set({ error: said(e) || null })
    return false
  } finally {
    set({ busy: false })
  }
}
export const unlock = () => answered(invoke('dock_unlock'))
export const startAnew = () => answered(invoke('dock_start_anew'))
export const lock = async () => {
  // What he deleted goes first, as a locked app deletes nothing. It locks in any case.
  if (data.leaving.length) await Promise.race([leaveNow(), new Promise((r) => setTimeout(r, 500))])
  void invoke('dock_shut').catch(() => {})
}

/** One thing he does: what went wrong stands on the page, never as the app said it, and it ends in false. `then` only when it was done. */
export async function run<T = null>(what: string, args: Record<string, unknown> = {}, then?: (r: T) => void) {
  if (data.busy) return
  set({ busy: true, error: null })
  try {
    const r = await act<T>(what, args)
    then?.(r)
    await refresh()
    return true
  } catch (e) {
    set({ error: said(e, what) || null })
    return false
  } finally {
    set({ busy: false })
  }
}

/** Deleted here: also where he had scrolled up to it, which is not read again. */
function gone(dock: string, message: string) {
  const had = data.said[dock]
  if (had) set({ said: { ...data.said, [dock]: { ...had, messages: had.messages.filter((m) => m.id !== message) } } })
}
const stays = (one: Leaving) => set({ leaving: data.leaving.filter((l) => l !== one) })
async function leave(one: Leaving) {
  if (one.sent || !data.leaving.includes(one)) return
  one.due = one.sent = true
  await act('delete', { dock: one.dock, message: one.id }).then(() => { gone(one.dock, one.id); stays(one); return refresh() }, (e) => {
    one.sent = false
    // They locked meanwhile: it goes as they open.
    if ((e as { code?: string } | null)?.code === 'shut') return
    stays(one)
    if (data.list?.docks.some((d) => d.id === one.dock)) set({ error: said(e) || null })
  })
}
const leaveNow = () => Promise.all(data.leaving.map((one) => { one.unsay(); return leave(one) }))
// An app put away may not run again for hours, and one that ends not at all.
document.addEventListener('visibilitychange', () => { if (document.hidden) void leaveNow() })
window.addEventListener('pagehide', () => void leaveNow())
/** Out of sight at once; it goes when nobody can press Undo any more. */
export function deleteHere(dock: string, { id, at }: Message) {
  const one: Leaving = { dock, id, at, due: false, sent: false, unsay: store.notice('Message deleted', { label: 'Undo', run: () => { if (!one.sent) stays(one) } }) }
  set({ leaving: [...data.leaving, one] })
  const mine = store.data.notice, stop = store.subscribe(() => {
    if (store.data.notice === mine) return
    stop()
    // Undo takes the notice away first, and is pressed after that.
    setTimeout(() => void leave(one))
  })
}
/** The last one he can see of a chat. */
export function lastOf(d: Dock): Dock['last'] {
  const away = data.leaving.filter((l) => l.dock === d.id)
  return away.some((l) => l.at === d.last?.at) ? data.said[d.id]?.messages.findLast((m) => !away.some((l) => l.id === m.id)) ?? null : d.last
}
/** His name for someone. Beside whatever else is under way: it is typed text, and `run` takes one thing at a time. */
export const rename = (dock: string, label: string) => void act('rename', { dock, label }).then(refresh, (e) => set({ error: said(e) || null }))

export const openAsk = (ask: Ask | null) => set({ ask, error: null })
/** The app locks the chats by itself after a while without him: this says he is there, twice a minute at most. */
let used = 0
export function stillHere() {
  if (!data.open || data.list?.idle == null || Date.now() - used < 30_000) return
  used = Date.now()
  void act('used').catch(() => {})
}

export function pick(id: string | null) {
  set({ picked: id, error: null })
  if (id && id !== OWN && data.open) void readSaid(id).catch(() => {})
}
/** What came while he had it open is read. */
const marked = new Map<string, number>()
export function read(id: string) {
  const d = data.list?.docks.find((d) => d.id === id)
  // Once for what is there: an app that does not take it is not asked again and again.
  const at = d?.last?.at ?? 0
  if (!d?.unread || marked.get(id) === at) return
  marked.set(id, at)
  void act('read', { dock: id }).then(refresh, () => {})
}
/** `onOpen` is the app shell's: on a phone it also leaves the list. */
export function show(id: string | null, onOpen: (route: string) => void) {
  pick(id)
  onOpen(DOCK_ROUTE)
}

const drafting = new Map<string, ReturnType<typeof setTimeout>>()
// The draft is the app's to keep; the list here has it at once, for when he comes back from another chat.
function draftHere(dock: string, text: string) {
  clearTimeout(drafting.get(dock))
  drafting.delete(dock)
  if (data.list) set({ list: { ...data.list, docks: data.list.docks.map((d) => (d.id === dock ? { ...d, draft: text || null } : d)) } })
}
export function keepDraft(dock: string, text: string) {
  draftHere(dock, text)
  drafting.set(dock, setTimeout(() => {
    drafting.delete(dock)
    void act('draft', { dock, text }).catch(() => {})
  }, 400))
}
/** His words go to the app at once and stand in the chat before the next reading. They are the draft there until it has
 *  taken them, which ends the draft with it: the chats can lock in between. */
export async function send(dock: string, text: string) {
  draftHere(dock, '')
  await act('draft', { dock, text }).catch(() => {})
  await act('send', { dock, text })
  await refresh()
}

// --- words

export const KINDS: Record<Kind, string> = { mac: 'Mac', windows: 'Windows', linux: 'Linux', iphone: 'iPhone', ipad: 'iPad', android: 'Android', unknown: 'Unknown kind' }
export const deviceName = (d: Pick<Device, 'name'> | undefined) => d?.name || 'A new device'
export const theirs = (d: Dock) => d.devices.filter((x) => !x.mine)
/** A device's name, or null where nobody knows it any more: then the sentence does without. */
export function nameOf(d: Dock | undefined, id: string | null): string | null {
  // One that is no longer in the chat can still be a device of his: in his own group, or as the hub names it.
  const there = d?.devices.find((x) => x.id === id) ?? data.list?.docks.find((x) => x.own)?.devices.find((x) => x.id === id)
  return there?.name || (id && data.list?.own.devices.find((x) => x.dockId === id)?.name) || (there ? deviceName(there) : null)
}
/** The other person: his own word for them, else the name of their device, else what is known: nobody yet. */
export const personOf = (d: Dock) => d.label || theirs(d).find((x) => x.name)?.name || 'New docked chat'
/** What stands in the way of writing in a chat, the first that counts. Several can be set at once: one that stopped for all
 *  also when this device was taken out of it, because then he can still end it from here. */
export function standing(d: Dock): 'undocked' | 'stopped' | 'out' | 'repair' | null {
  if (d.state === 'undocked') return 'undocked'
  if (d.stopped || d.fault?.code === 'stopped') return 'stopped'
  if (d.removed) return 'out'
  return d.fault?.repair ? 'repair' : null
}
export const chats = (list: List | null) => list?.docks.filter((d) => !d.own) ?? []
/** A program running as that person reads along there; what a device did not say counts as such. */
export const readsAlong = (d: Device) => d.kind === 'windows' || d.kind === 'linux' || d.kind === 'unknown' || d.kind === null

/** Where a link leads, as its hub reads it: `vocorum-dock://<host>:<port>/1/<dock>#<fingerprint>.<token>`. */
export function linkHub(link: string): string | null {
  let url: URL
  try { url = new URL(link.trim()) } catch { return null }
  if (url.protocol !== 'vocorum-dock:' || !/^\/1\/[\w-]{22}$/.test(url.pathname) || !/^#[\w-]{43}\.[\w-]{43}$/.test(url.hash) || !url.host) return null
  return url.host
}

/** A text in parts: what is a web address, and what is not. Only http and https: anything else is text. */
export function parts(text: string): Array<{ text: string; url?: string }> {
  const out: Array<{ text: string; url?: string }> = []
  let from = 0
  for (const m of text.matchAll(/\bhttps?:\/\/[^\s<>"'`]+/g)) {
    const url = m[0].replace(/[.,;:!?)\]}]+$/, '')
    if (!URL.canParse(url)) continue
    if (m.index > from) out.push({ text: text.slice(from, m.index) })
    out.push({ text: url, url })
    from = m.index + url.length
  }
  if (from < text.length) out.push({ text: text.slice(from) })
  return out
}

// Matrix's table for the seven emoji of a safety code (Matrix client-server spec, SAS verification), by number.
export const SAS: Array<[string, string]> = [
  ['🐶', 'Dog'], ['🐱', 'Cat'], ['🦁', 'Lion'], ['🐎', 'Horse'], ['🦄', 'Unicorn'], ['🐷', 'Pig'], ['🐘', 'Elephant'], ['🐰', 'Rabbit'],
  ['🐼', 'Panda'], ['🐓', 'Rooster'], ['🐧', 'Penguin'], ['🐢', 'Turtle'], ['🐟', 'Fish'], ['🐙', 'Octopus'], ['🦋', 'Butterfly'], ['🌷', 'Flower'],
  ['🌳', 'Tree'], ['🌵', 'Cactus'], ['🍄', 'Mushroom'], ['🌏', 'Globe'], ['🌙', 'Moon'], ['☁️', 'Cloud'], ['🔥', 'Fire'], ['🍌', 'Banana'],
  ['🍎', 'Apple'], ['🍓', 'Strawberry'], ['🌽', 'Corn'], ['🍕', 'Pizza'], ['🎂', 'Cake'], ['❤️', 'Heart'], ['😀', 'Smiley'], ['🤖', 'Robot'],
  ['🎩', 'Hat'], ['👓', 'Glasses'], ['🔧', 'Spanner'], ['🎅', 'Santa'], ['👍', 'Thumbs Up'], ['☂️', 'Umbrella'], ['⌛', 'Hourglass'], ['⏰', 'Clock'],
  ['🎁', 'Gift'], ['💡', 'Light Bulb'], ['📕', 'Book'], ['✏️', 'Pencil'], ['📎', 'Paperclip'], ['✂️', 'Scissors'], ['🔒', 'Lock'], ['🔑', 'Key'],
  ['🔨', 'Hammer'], ['☎️', 'Telephone'], ['🏁', 'Flag'], ['🚂', 'Train'], ['🚲', 'Bicycle'], ['✈️', 'Aeroplane'], ['🚀', 'Rocket'], ['🏆', 'Trophy'],
  ['⚽', 'Ball'], ['🎸', 'Guitar'], ['🎺', 'Trumpet'], ['🔔', 'Bell'], ['⚓', 'Anchor'], ['🎧', 'Headphones'], ['📁', 'Folder'], ['📌', 'Pin'],
]
