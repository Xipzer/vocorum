// Unread chats are opened one after the other, each for a second or two, and the next is nearly always a row or two from
// the last. So once a chat stands, the newest messages of the unread ones nearest to it in the list are asked for, by the
// same question the press on them asks (App.tsx): pressed, they are there, with what came since the device kept them.
import { asking, FIRST_MS, whenQuiet } from './api.ts'
import { hubUpAt } from './event-sequence.ts'
import { readJobsAhead } from './jobs.ts'
import { whenStill } from './nav-slide.ts'
import { firstPageIn, store } from './store.ts'

const NEAREST = 4
// On a phone network, where the browser tells it.
const NEAREST_MOBILE = 2
// Nothing asked and nothing on its way for so long.
const REST_MS = 300
// A hub that has just come up has enough to do for all who come back. One that was there while he was away has not.
const HUB_MS = 10_000

const idle = () => new Promise<void>((done) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(() => done(), { timeout: 1000 }) : setTimeout(done, 30)))
// The lists of a start go first.
const quiet = () => new Promise<void>((done) => (asking() ? void whenQuiet(done, FIRST_MS) : done()))

function nearest(chat: string) {
  const line = (navigator as { connection?: { type?: string; saveData?: boolean } }).connection
  if (line?.saveData) return []
  const most = line?.type === 'cellular' ? NEAREST_MOBILE : NEAREST
  const rows = [...document.querySelectorAll<HTMLElement>('.channel-list .channel[data-nav]')], at = rows.findIndex((row) => row.dataset['nav'] === chat)
  const ids: string[] = []
  if (at >= 0) for (let off = 1; at + off < rows.length || at - off >= 0; off++) {
    for (const row of [rows[at + off], rows[at - off]]) if (row?.classList.contains('unread')) ids.push(row.dataset['nav']!)
    if (ids.length >= most) break
  }
  return ids.slice(0, most)
}

const unread = (id: string) => document.querySelector(`.channel-list .channel.unread[data-nav="${id}"]`) !== null

// The opened chat has all of its own.
function settled(chat: string) {
  const page = store.data.messages[chat]
  return store.data.online && document.visibilityState === 'visible' && firstPageIn(page) && !page.loading && !page.staleFrom
}

// Since when the chat last opened is settled: the list coming before him does not begin that anew.
let rest = { chat: '', since: 0 }

/** He is in this chat, or has the list before him with it. Returns what ends it: he has gone on. */
export function readNearest(chat: string): () => void {
  let on = true, timer = 0
  const read = async () => {
    deaf()
    await quiet()
    let stretch: Promise<void> | undefined
    for (const id of nearest(chat)) {
      await idle()
      if (!on || !settled(chat)) return
      // Read meanwhile, here or on another device.
      if (!unread(id)) continue
      readJobsAhead(id)
      // A slow line is no reason to leave the hub idle: the next page goes out beside the stretch before it.
      const [got] = await Promise.all([store.chatAhead(id).catch(() => undefined), stretch])
      stretch = got?.stretch
    }
  }
  // Told of news, never asking for it: a chat can stay unsettled for as long as the hub is away.
  const look = () => {
    if (!settled(chat)) { rest.since = 0; window.clearTimeout(timer); timer = 0; return }
    const now = performance.now()
    rest.since ||= now
    timer ||= window.setTimeout(() => void read(), Math.max(rest.since + REST_MS, hubUpAt() + HUB_MS) - now)
  }
  let deaf = () => {}
  const still = whenStill(() => {
    if (rest.chat !== chat) rest = { chat, since: 0 }
    const off = store.subscribe(look)
    document.addEventListener('visibilitychange', look)
    deaf = () => { off(); document.removeEventListener('visibilitychange', look) }
    look()
  })
  return () => { on = false; still(); deaf(); window.clearTimeout(timer) }
}
