// Every chat that stands in his lists opens with its last screen, also with no hub in reach (kept-screens.ts). While he does
// nothing and the line is good, the screens this device lacks are asked for, one after the other. From then on they are kept
// true by what the hub tells anyway: that costs nothing over the line. The hub counts the changes of each chat, and
// so does this: after a gap only those are asked about again of which the numbers differ, and as a rule only for what is new.
import { api, type Channel, type Message } from './api.ts'
import { changeScreens, keepEmpty, keepScreen, keepScreensOf, noneKept, readScreen, screensOf, type Change } from './kept-screens.ts'
import { placedThreads } from './background.ts'
import { KEEP_DAYS } from './kept-owner.ts'
import { keepable } from './message-cache.ts'
import { whenStill } from './nav-slide.ts'
import { effective } from './notify.ts'
import { onMobileData } from './photo-size.ts'
import { givenBack, snowflakeGt, store } from './store.ts'
import { indexThreads, inList, snowflakeTime } from './thread-list.ts'

// A line that has just come up brings everything missed first, and what he opens then.
const LINE_MS = 10_000
// Between two chats: the hub, and this page, have others to answer.
const NEXT_MS = 250
// An agent writes its message anew every second or two while it works: the device is told that often enough.
const WRITE_MS = 60_000
// What was taken back does not wait that long: an app that is ended meanwhile would keep it.
const GONE_MS = 1000
// Until so long after a message was written it may still have been edited.
const EDITED_MS = 10 * 60_000
const LOOK_MS = 5 * 60_000
const SOON_MS = 3000
// A chat in which nothing is written is asked for again before what is kept of it is too old to show.
const RENEW_MS = KEEP_DAYS / 2 * 86_400_000

/** The chats whose screen here is as the hub has it, as far as this line has told. */
const current = new Set<string>()
/** Those with nothing to keep, up to which message. */
const bare = new Map<string, string | undefined>()
/** Its answer is on its way: what is told meanwhile goes over that, not over the screen from before. */
let asked: string | undefined
let changes = new Map<string, Change>()
/** Of the other chats what was edited and taken away: the screen of before lacks more than that, and is not made newer by it. */
let apart = new Map<string, Change>()
/** The hub's count of what changed in each chat, as its state had it and with what was told since. One too few asks for a chat
 *  once more; one too many would hide a change that nobody told. So what the state may have counted already is not counted: all
 *  that comes on a line before its state, and shortly after it (`from`). */
let counted = { instance: '', versions: {} as Record<string, number>, told: new Map<string, number>(), from: Infinity }
const as = (id: string) => `${counted.instance}:${(counted.versions[id] ?? 0) + (counted.told.get(id) ?? 0)}`
/** The line those of `current` were true on. */
let line = 0
let toldAt = 0, running = false, lookAt: ReturnType<typeof setTimeout> | undefined, writeAt: ReturnType<typeof setTimeout> | undefined, writeDue = 0

const who = () => { const { state, keptAt, pendingAccess } = store.data; return state?.bot?.id && keptAt === undefined && !pendingAccess ? `${state.bot.id}:${state.me.id}` : undefined }
const TEXT = new Set([0, 1, 2, 3, 5])
/** What stands in the lists of all his servers and among his direct messages, newest first. */
export function listedChats(): string[] {
  const { state, seen, mentions, favourites } = store.data, { lasts } = store
  if (!state) return []
  const working = new Set(placedThreads(store.data).listed.split(' '))
  const waits = (t: Channel) => (snowflakeGt(lasts[t.id], seen[t.id]) && effective(state, t).mutedUntil === null) || (mentions[t.id] ?? 0) > 0, pinned = new Set(favourites)
  const { visible } = indexThreads(state.threads, lasts, Date.now(), (t) => working.has(t.id) || waits(t))
  const has = (c: Channel | undefined) => Boolean(c && lasts[c.id] && givenBack(c))
  return [...state.channels.filter((c) => TEXT.has(c.type) && has(c)).map((c) => c.id), ...state.threads.filter((t) => inList(t, visible, pinned, waits) && has(t)).map((t) => t.id)]
    .sort((a, b) => (snowflakeGt(lasts[a], lasts[b]) ? -1 : 1))
}

const quiet = () => store.upToDate() && document.visibilityState === 'visible' && performance.now() - store.onlineAt > LINE_MS && !Object.values(store.data.messages).some((page) => page.loading)
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const still = () => new Promise<void>((done) => void whenStill(() => (typeof requestIdleCallback === 'function' ? requestIdleCallback(() => done(), { timeout: 1000 }) : done())))

// A chat was just being read, or he had only just come back: that is over in a moment. Where it is not, or a chat could not be had or kept,
// each look comes twice as late as the one before, up to the usual five minutes. Only a chat that was kept has them begin anew: with a
// device that takes nothing the same chats would be asked for every three seconds. A new line and a page seen again look by themselves.
let tries = 0, news = 0
/** The line is new, or he is back in the app: what failed before counts no more, for a run that is still under way neither. */
const anew = (ms: number) => { tries = 0; news++; look(ms) }
const soon = () => { if (store.data.online && !document.hidden) look(Math.min(SOON_MS * 2 ** tries++, LOOK_MS)) }

async function fill() {
  const me = who()
  if (running || noneKept()) return
  if (!me || !quiet()) return soon()
  running = true
  // One of the chats did not come, or the device did not take it. The next look is then a further step, whatever else was kept.
  let missed = false
  const step = tries, since = news, again = () => { if (missed && since === news) tries = step; soon() }
  try {
    const listed = listedChats(), kept = await screensOf(new Set(listed))
    for (const id of current) if (!kept.has(id)) current.delete(id)
    // Over a phone network only what he is likely to open and has nothing of: the rest waits for a better line.
    const mobile = onMobileData()
    for (const id of listed) {
      // Taken from him since the list was made.
      if (!givenBack(store.channel(id))) continue
      const head = kept.get(id), last = store.last(id)
      if (current.has(id) || (bare.has(id) && bare.get(id) === last)) continue
      // By the hub's own count nothing changed there. One that was started anew counts from nought.
      const same = head && counted.instance && head.as.startsWith(`${counted.instance}:`)
      if (same && head.as === as(id) && head.at > Date.now() - RENEW_MS) { current.add(id); continue }
      if (head && !same && head.last === last && snowflakeTime(last) < head.at - EDITED_MS && head.at > Date.now() - RENEW_MS) { current.add(id); continue }
      // Read already, for him or ahead of him: that is taken as it stands.
      const here = store.data.messages[id]
      if (here && !here.loading && !here.staleFrom && !here.kept && !here.gaps?.length && here.list.findLast((m) => !m.local)?.id === last) {
        current.add(id)
        const taken = await keepScreen(me, id, here.list.filter(keepable).slice(-50), !here.hasMore && here.list.length <= 50, as(id)).catch(() => undefined)
        if (taken === false) bare.set(id, last)
        if (taken) tries = 0
        else current.delete(id)
        if (taken === undefined) missed = true
        continue
      }
      if (mobile && head) continue
      await still()
      if (who() !== me || !quiet()) return again()
      const taken = await ask(me, id, head && head.at > Date.now() - RENEW_MS ? { changed: same ? numberOf(as(id)) - numberOf(head.as) : undefined } : undefined)
      if (noneKept()) return
      if (taken) tries = 0
      else missed = true
      await pause(NEXT_MS)
    }
  } finally { running = false }
  if (missed) again()
  else tries = 0
}

const numberOf = (count: string) => Number(count.slice(count.lastIndexOf(':') + 1))
/** `known`: there is a screen of it, and only what came since is asked for, unless that fills one by itself. `changed`: how much
 *  changed there by the hub's count; where that is more than what is new, something was edited or taken away as well. False: it is not kept. */
async function ask(me: string, id: string, known?: { changed: number | undefined }) {
  // What is told while the answer is on its way goes over it.
  const change: Change = new Map(), line = store.onlineAt, last = store.last(id), count = as(id)
  changes.set(id, change)
  current.add(id)
  asked = id
  try {
    const screen = known ? await readScreen(id) : undefined, open = known?.changed === undefined && screen?.messages.find((m) => snowflakeTime(m.id) > screen.at - EDITED_MS)?.id
    const after = open ? String(BigInt(open) - 1n) : screen?.last
    let page = after ? await api.newest(id, 50, after) : undefined
    if (screen && page && !page.hasMore && (known?.changed === undefined || known.changed === page.messages.length)) page = { messages: [...screen.messages.filter((m) => !snowflakeGt(m.id, after)), ...page.messages], hasMore: !screen.start && !screen.empty }
    else page = await api.newest(id, 50)
    if (who() !== me || line !== store.onlineAt || !store.data.online || !givenBack(store.channel(id))) throw new Error('Not his to keep now')
    const taken = last && !page.messages.length && !page.hasMore ? await keepEmpty(me, id, last, count) : await keepScreen(me, id, page.messages.filter(keepable), !page.hasMore, count)
    if (taken === undefined) throw new Error('The device keeps nothing now')
    if (!taken) bare.set(id, last)
    apart.delete(id)
    return true
  } catch {
    current.delete(id)
    if (changes.get(id) === change) changes.delete(id)
    return false
  } finally {
    asked = undefined
    if (!change.size && changes.get(id) === change) changes.delete(id)
  }
}

function look(ms: number) {
  clearTimeout(lookAt)
  lookAt = setTimeout(() => { look(LOOK_MS); void fill().catch(() => {}) }, ms)
}

function write() {
  clearTimeout(writeAt)
  writeAt = undefined
  const me = who(), told = changes
  if (!me) return
  changes = new Map()
  const late = asked && told.get(asked)
  if (late) { told.delete(asked!); changes.set(asked!, late); writeIn(WRITE_MS) }
  const others = apart
  apart = new Map()
  void changeScreens(me, others).catch(() => {})
  const counts = new Map([...told.keys()].map((id) => [id, as(id)]))
  void changeScreens(me, told, toldAt, counts).catch(() => { for (const id of told.keys()) current.delete(id) })
}

function writeIn(ms: number) {
  const at = performance.now() + ms
  if (writeAt !== undefined && writeDue <= at) return
  clearTimeout(writeAt)
  writeDue = at
  writeAt = setTimeout(write, ms)
}

function heard(id: string, messageId: string, message: Message | null) {
  if (noneKept()) return
  // On a line that is only just back the state is still to come, and with it what was written in the gap.
  const known = current.has(id) && line === store.onlineAt, all = known ? changes : apart
  let change = all.get(id)
  if (!change) all.set(id, change = new Map())
  change.set(messageId, message)
  if (known) toldAt = Date.now()
  writeIn(message ? WRITE_MS : GONE_MS)
}

/** Kept from now on. Once, as the app starts. */
export function keepLastScreens() {
  store.onEvent((type, d) => {
    // A start whose state came before its line, with nothing in between: no other state follows.
    if (type === 'GREETED') return back()
    // How far he read is no change of the chat, for the hub neither.
    if (type.startsWith('MESSAGE_') && type !== 'MESSAGE_ACK' && d?.channel_id && line === store.onlineAt && performance.now() > counted.from) counted.told.set(d.channel_id, (counted.told.get(d.channel_id) ?? 0) + 1)
    if (type === 'MESSAGE_CREATE' || type === 'MESSAGE_UPDATE') {
      const message = d as Message
      if (!keepable(message)) return
      heard(message.channel_id, message.id, message)
      // A thread shows the message it was started from, and has its id.
      if (type === 'MESSAGE_UPDATE') heard(message.id, message.id, message)
    } else if (type === 'MESSAGE_DELETE' || type === 'MESSAGE_DELETE_BULK') {
      for (const id of (d.ids ?? [d.id]) as string[]) { heard(d.channel_id, id, null); heard(id, id, null) }
    }
  })
  line = store.onlineAt
  const back = () => {
    if (line === store.onlineAt) return
    line = store.onlineAt
    // What was told before the gap is still right; what came in it was not told.
    write()
    current.clear()
    anew(LINE_MS + 500)
  }
  store.onSnapshot(() => {
    back()
    const { instance = '', versions = {} } = store.data.state?.history ?? {}
    counted = { instance, versions, told: new Map(), from: performance.now() + LINE_MS }
    const me = who(), may = (id: string) => givenBack(store.channel(id))
    for (const id of current) if (!may(id)) { current.delete(id); changes.delete(id); apart.delete(id) }
    if (me) void keepScreensOf(me, may).catch(() => {})
  })
  store.onViewerChange(() => { current.clear(); bare.clear(); changes = new Map(); apart = new Map() })
  document.addEventListener('visibilitychange', () => { if (document.hidden) return write(); anew(2000) })
  window.addEventListener('pagehide', write)
  look(LINE_MS + 500)
}
