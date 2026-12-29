// A day of agents and lost lines, played in minutes to pages that stay open, and the judge of what they show: a page opened
// at that moment at the same address. Whatever a page that lived through it draws otherwise is a fault. What is played comes
// from one seed, so a find can be played again, and with fewer and fewer of its events (`only`) until the ones that make it
// are left.
import type { Page, Request, WebSocketRoute } from 'playwright-core'
import type { Message, TextChannel, ThreadChannel } from 'discord.js'
import { Hub } from '../src/hub.ts'
import { startFold, type Size } from './fold-kit.ts'
import { pairedDevice, waitFor } from './helpers.ts'

export const random = (seed: number) => {
  let s = (seed * 48271) % 2147483647 || 1
  const next = () => (s = (s * 48271) % 2147483647) / 2147483647
  return { next, upTo: (n: number) => Math.floor(next() * n), of: <T>(all: readonly T[]) => all[Math.floor(next() * all.length)] as T, chance: (p: number) => next() < p }
}
export type Random = ReturnType<typeof random>
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

type Thread = { at: ThreadChannel; name: string; archived: boolean; locked: boolean; sent: Message[]; growing?: { m: Message; words: string[]; n: number }; ask?: Message; queue: number; form?: boolean; sleeps?: boolean; job?: { id: string; value: number } }
type Run = { startedAt: number; waiting: boolean; background: number }

/** One of his pages and the line it hangs on. */
export type Lived = { name: string; size: Size; p: Page; chat: string; line: Line; walks: boolean }
type Line = { away: boolean; /** Answers come up to this late, as the hub gave them before. */ late: number; lose(): Promise<void>; back(): Promise<void>; sleep(): Promise<void>; wake(): Promise<void> }

export async function startLived({ seed, threads: many = 16 }: { seed: number; threads?: number }) {
  const f = await startFold()
  let hub = f.hub
  const { bot, credential, kimaki, website } = f.demo
  const r = random(seed), threads: Thread[] = [], runs = new Map<string, Run>()
  const played: string[] = []
  const port = hub.port
  let phone = await pairedDevice(hub, 'elsewhere')
  let epoch = '', seq = Date.now()
  const tell = async (path: string, method: string, body: unknown, more: Record<string, string> = {}) => {
    const res = await fetch(`${hub.localUrl}${path}`, { method, headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json', ...more }, body: JSON.stringify(body) })
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
    return res.json() as Promise<Record<string, unknown>>
  }
  const hello = async () => {
    epoch = String((await waitFor(() => tell('/hub/hello', 'POST', { features: ['live', 'activity-v1', 'thread-background', 'delivery'] }).catch(() => null), { timeout: 30_000 })).activityEpoch)
    await activity()
    for (const t of threads) if (t.queue || t.sleeps) await queue(t)
  }
  const activity = (ended: Array<{ id: string; how: string; at: number }> = []) => tell('/hub/activity', 'PUT', { epoch, seq: ++seq, ended,
    threads: [...runs].map(([id, run]) => ({ id, running: !run.background, workers: false, waiting: run.waiting, startedAt: run.startedAt, ...(run.background && { background: run.background }) })) })
  const queue = (t: Thread) => tell(`/hub/queues/${t.at.id}`, 'PUT', { seq: ++seq, left: [], merge_auto: false, sleep: t.sleeps ? { until: Date.now() + 3_600_000, reason: 'the long copy' } : null,
    items: Array.from({ length: t.queue }, (_, i) => ({ id: `q-${i}`, from: { kind: 'agent', name: 'Harbour' }, text: `Look at pier ${i} next`, queuedAt: Date.now() - 1000 * (9 - i) })) })
  const mine = (path: string, method: string, json?: object) => phone.json(path, { method, ...(json && { json }) }).catch((error) => { if (!/\b(404|409)\b/.test(String(error))) throw error })
  const make = async (parent: TextChannel, name: string) => {
    const at = await parent.threads.create({ name }) as ThreadChannel, t: Thread = { at, name, archived: false, locked: false, sent: [], queue: 0 }
    t.sent.push(await at.send(`Begun: ${name}`))
    threads.push(t)
    return t
  }
  const words = ['tide', 'pier', 'lamp', 'rope', 'gull', 'mast', 'buoy', 'sand', 'reef', 'dock']
  const line = (n: number) => Array.from({ length: n }, () => r.of(words)).join(' ')
  const FOOT = '-# *kimaki ⋅ main ⋅ 2m 10s ⋅ 31% ⋅ claude-opus-5-5*'
  const send = async (t: Thread, content: string) => { const m = await t.at.send(content); t.sent.push(m); return m }

  // Who is typing is told to those who are there, and counts for 20 seconds (working.ts).
  let typed = 0, types = true
  // Each is one thing that happens in his day; the number is how often beside the others.
  const EVENTS: Record<string, [number, (t: Thread) => Promise<unknown>]> = {
    says: [22, (t) => send(t, `${line(6)}.`)],
    step: [16, (t) => send(t, `-# ┣ read src/${r.of(words)}.ts`)],
    grows: [18, async (t) => {
      const g = t.growing ??= { m: await send(t, r.of(words)), words: [], n: 0 }
      g.words.push(line(12))
      await g.m.edit(g.words.join('. ')).catch(() => {})
      if (++g.n > 4) t.growing = undefined
    }],
    begins: [9, async (t) => { runs.set(t.at.id, { startedAt: Date.now(), waiting: false, background: 0 }); await activity(); if (!types) return; await t.at.sendTyping(); typed = Date.now() }],
    ends: [9, async (t) => {
      if (!runs.delete(t.at.id)) return
      await send(t, `${line(4)}.\n${FOOT}`)
      await activity([{ id: t.at.id, how: r.of(['finished', 'finished', 'failed', 'stopped']), at: Date.now() }])
    }],
    background: [3, async (t) => { const run = runs.get(t.at.id); if (run) { run.background = run.background ? 0 : 1 + r.upTo(3); await activity() } }],
    asks: [4, async (t) => {
      t.ask = await t.at.send({ content: `**Question:** Which ${r.of(words)} first?`, components: [{ type: 1, components: [{ type: 2, style: 1, label: 'The old one', custom_id: 'commit' }, { type: 2, style: 2, label: 'The new one', custom_id: 'other' }] }] as never })
      t.sent.push(t.ask)
      const run = runs.get(t.at.id)
      if (run) { run.waiting = true; await activity() }
    }],
    answered: [4, async (t) => {
      if (!t.ask) return
      await t.ask.edit({ content: `${t.ask.content}\n-# answered: The old one`, components: [] }).catch(() => {})
      t.ask = undefined
      const run = runs.get(t.at.id)
      if (run) { run.waiting = false; await activity() }
    }],
    // A page of questions beside its thread, and closed again.
    form: [3, async (t) => {
      if (t.archived) return // The hub takes none for it, and says so.
      t.form = !t.form
      if (!t.form) return tell(`/hub/workspace/${t.at.id}/items/plan/form`, 'POST', { state: 'closed' })
      return tell(`/hub/workspace/${t.at.id}/items/plan`, 'PUT', { title: `The ${r.of(words)}`, sections: [{ title: 'Needs you', items: [{ id: `q-${t.sent.length}`, title: 'Which one?', choices: [{ label: 'Yes' }, { label: 'No' }] }] }] }, { 'x-ws-kind': 'briefing' })
    }],
    retries: [2, (t) => send(t, `-# retrying in ${2 + r.upTo(28)}s (attempt 2): the service is overloaded`)],
    queues: [5, async (t) => { t.queue = r.upTo(4); await queue(t) }],
    sleeps: [2, async (t) => { t.sleeps = !t.sleeps; await queue(t) }],
    job: [4, async (t) => {
      t.job ??= { id: `copy-${t.sent.length}`, value: 0 }
      t.job.value += 20 + r.upTo(40)
      const done = t.job.value >= 100
      await tell(`/hub/jobs/${t.at.id}/${t.job.id}`, 'PUT', { label: 'Copying the maps', value: Math.min(100, t.job.value), max: 100, unit: '%', at: Date.now(), ...(done && { state: 'done' }) })
      if (done) t.job = undefined
    }],
    mentions: [3, (t) => send(t, `<@${f.owner}> ${line(4)}?`)],
    'mentions by an edit': [2, async (t) => { const m = t.sent.at(-1); if (m && m !== t.ask && m !== t.growing?.m) await m.edit(r.chance(0.6) ? `<@${f.owner}> ${line(3)}?` : `${line(3)}.`).catch(() => {}) }],
    'unsays many': [1, async (t) => { const gone = t.sent.splice(-2).filter((m) => m !== t.ask && m !== t.growing?.m); if (gone.length > 1) await mine(`/client/channels/${t.at.id}/messages/bulk-delete`, 'POST', { message_ids: gone.map((m) => m.id) }) }],
    renames: [4, async (t) => { t.name = `${r.of(words)} ${r.of(words)} ${r.upTo(90)}`; await t.at.setName(t.name) }],
    made: [3, () => make(r.of([kimaki, website]) as TextChannel, `${r.of(words)} ${r.upTo(900)}`)],
    archives: [3, async (t) => { t.archived = !t.archived; await t.at.setArchived(t.archived) }],
    locks: [1, async (t) => { t.locked = !t.locked; await t.at.setLocked(t.locked) }],
    unthreads: [1, async (t) => { if (threads.length < 8 || kept.has(t.at.id)) return; threads.splice(threads.indexOf(t), 1); runs.delete(t.at.id); await t.at.delete(); await activity() }],
    unsays: [3, async (t) => { const m = t.sent.splice(1 + r.upTo(Math.max(1, t.sent.length - 1)), 1)[0]; if (m && m !== t.ask) await m.delete().catch(() => {}) }],
    reacts: [2, (t) => r.of(t.sent).react(r.of(['👍', '🎉'])).catch(() => {})],
    'writes elsewhere': [5, (t) => mine(`/client/channels/${t.at.id}/messages`, 'POST', { content: line(5) })],
    'reads elsewhere': [7, async (t) => { const last = t.sent.at(-1); if (last) await mine('/client/read', 'PUT', { read: { [t.at.id]: last.id } }) }],
    'marks unread elsewhere': [2, async (t) => { const m = t.sent.at(-1); if (m && !kept.has(t.at.id)) await mine('/client/read', 'PUT', { unread: { [t.at.id]: m.id } }) }],
    'pins a message elsewhere': [2, async (t) => { const m = t.sent.at(-1); if (m) await mine(`/client/channels/${t.at.id}/pins/${m.id}`, r.chance(0.7) ? 'PUT' : 'DELETE') }],
    'pins a thread elsewhere': [2, (t) => mine(`/client/favourites/${t.at.id}`, r.chance(0.6) ? 'PUT' : 'DELETE')],
    'mutes elsewhere': [2, (t) => mine(`/client/notifications/${t.at.id}`, 'PUT', { level: r.of(['all', 'mentions', 'nothing', null]), muted_until: r.chance(0.4) ? Date.now() + 9e6 : null })],
    'keeps a message elsewhere': [1, async (t) => { const m = t.sent.at(-1); if (m) await mine(`/client/bookmarks/${t.at.id}/${m.id}`, r.chance(0.7) ? 'PUT' : 'DELETE') }],
    'clears a mention elsewhere': [2, (t) => mine('/client/mentions/dismiss', 'POST', { channel_id: t.at.id })],
    channel: [1, async () => { const c = r.of([kimaki, website]) as TextChannel; if (r.chance(0.5)) await c.setTopic(line(4)); else await c.setName(`${r.of(['kimaki', 'website', 'harbour'])}-${r.upTo(9)}`) }],
  }
  const bag = Object.entries(EVENTS).flatMap(([name, [n]]) => Array.from({ length: n }, () => name))
  /** The chats his pages stand in: not deleted under them. */
  const kept = new Set<string>()
  for (let i = 0; i < many; i++) await make((i % 3 ? kimaki : website) as TextChannel, `${words[i % 10]} ${i}`)
  await hello()

  const pages: Lived[] = []
  async function live(name: string, size: Size, { walks = false } = {}) {
    const touch = size === 'phone' || (typeof size === 'object' && size.width < 1200)
    const p = await f.page(size, {}, { touch, motion: true })
    quiet(p)
    const sockets = new Set<WebSocketRoute>()
    const l: Line = {
      away: false, late: 0,
      async lose() { l.away = true; for (const s of [...sockets]) { sockets.delete(s); await s.close({ code: 1001 }).catch(() => {}) } },
      async back() { l.away = false; await p.evaluate(() => void window.dispatchEvent(new Event('online'))) },
      async sleep() { await shown(false); await l.lose() },
      async wake() { l.away = false; await shown(true) },
    }
    const shown = (on: boolean) => p.evaluate((on) => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: !on })
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: on ? 'visible' : 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
    }, on)
    await p.routeWebSocket('**/client/events', (client) => { if (l.away) return void client.close({ code: 1001 }); client.connectToServer(); sockets.add(client) })
    await p.route('**/client/**', async (route) => {
      if (l.away) return route.abort().catch(() => {})
      if (!l.late || route.request().method() !== 'GET') return route.fallback()
      // Given by the hub now, here only later: what happened meanwhile has come over the event line before it.
      const response = await route.fetch().catch(() => null)
      if (!response) return route.abort().catch(() => {})
      await pause(l.late * Math.random())
      if (l.away) return route.abort().catch(() => {})
      await route.fulfill({ response }).catch(() => {})
    })
    const chat = threads[pages.length % threads.length]!.at.id
    kept.add(chat)
    await f.go(p, `#/c/${chat}`)
    const one: Lived = { name, size, p, chat, line: l, walks }
    pages.push(one)
    return one
  }
  const visit = async (one: Lived) => {
    const to = r.of(threads.filter((t) => !t.archived)).at.id
    kept.delete(one.chat)
    kept.add(one.chat = to)
    for (const other of pages) kept.add(other.chat)
    await one.p.evaluate((to) => { location.hash = to }, `#/c/${to}`)
  }
  /** The hub ends and is there again on its port, as with every version put on it. */
  async function restart() {
    await hub.stop()
    hub = new Hub({ ...hub.options, port })
    await hub.start()
    // What this process kept open to the hub before ends with it.
    await Promise.all(Array.from({ length: 12 }, () => fetch(hub.localUrl).catch(() => null)))
    const cookie = phone
    phone = Object.assign(Object.create(Object.getPrototypeOf(cookie)), cookie, { hub })
    await waitFor(() => bot.ws.status === 0 && hub.twin.connectedGatewayTokens().size, { timeout: 30_000 })
    await hello()
  }
  /** `only`: of the events drawn, those whose number it takes. */
  async function play(n: number, typing = true, only: (i: number) => boolean = () => true) {
    types = typing
    for (let i = 0; i < n; i++) {
      const name = r.of(bag), t = r.of(threads), at = played.length
      played.push(`${at} ${name} ${t.name}`)
      if (!only(at)) continue
      try { await EVENTS[name]![1](t) } catch (error) { throw new Error(`event ${at} (${name}, ${t.name}): ${(error as Error).message}`) }
    }
  }
  /** Every page has its line again, nobody types any more, and what the hub says a moment later has come. */
  const rest = async () => {
    await Promise.all(pages.map((one) => one.p.waitForFunction(() => document.querySelector('.system-light')?.classList.contains('green'), undefined, { timeout: 60_000 })))
    await Promise.all([pause(2500), pause(typed + 20_500 - Date.now())])
  }
  const stop = async () => { await f.browser.close(); await f.demo.stop(); await hub.stop(); await f.stop().catch(() => {}) }
  return { f, r, threads, pages, played, live, visit, restart, play, rest, stop, hub: () => hub }
}
export type Day = Awaited<ReturnType<typeof startLived>>

const HIS_LINE = 'under his line'
// Everything that opens over the chat or beside it, by the press that opens it: [where, name of the button]. The page's own
// lists are read from what it knows and asked again, so each is opened on both pages and read once it is still.
const HEADER = '.app > .chat .chat-header', BELOW = '.user-panel, .bottom-bar'
const DOORS: Array<[string, string, string?]> = [
  [HEADER, 'Threads'], [HEADER, 'Pinned Messages'], [HEADER, 'Members'], [BELOW, 'Agents'], [BELOW, 'Machines'],
  ...['For you', 'Unreads', 'Mentions', 'Bookmarks', 'Reminders'].map((tab): [string, string, string] => [BELOW, 'Inbox', tab]),
]
const nameOf = ([, button, tab]: (typeof DOORS)[number]) => tab ?? button
/** The words of what is open behind a door, line by line; null where this size has no such door. */
async function behind(p: Page, [where, button, tab]: (typeof DOORS)[number]) {
  const press = (where: string, name: string, role = 'button') => p.evaluate(({ where, name, role }) => {
    const el = [...document.querySelectorAll<HTMLElement>(where)].flatMap((at) => [...at.querySelectorAll<HTMLElement>(role)]).find((el) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().startsWith(name))
    el?.click()
    return Boolean(el)
  }, { where, name, role })
  if (!await press(where, button)) return null
  await pause(150)
  if (tab && !await press('body', tab, '[role=tab]')) return null
  await atRest(p, 500, 6000)
  const lines = await p.evaluate(() => {
    const clocks = (s: string) => s.replace(/\s+/g, ' ').trim().replace(/\b\d+ ?(ms|s|m|h|d|min|mins|sec|secs|seconds?|minutes?|hours?)\b/g, '#').replace(/(# ?)+/g, '# ').replace(/just now|now$/, '# ').trim()
    // Piece by piece: a name and a time side by side have no space between them.
    const pieces = (el: Element | null): string => [...el?.childNodes ?? []].map((n) => (n.nodeType === 3 ? clocks(n.textContent ?? '') : n.nodeType === 1 ? pieces(n as Element) : '')).filter(Boolean).join(' ')
    const open = [...document.querySelectorAll('.app > :not(nav, .chat, .skip-link), body > :not(#root, script, style)')]
    return open.flatMap((at) => [...at.querySelectorAll('*')]).flatMap((el) => {
      if (!el.checkVisibility() || el.closest('svg')) return []
      // Read as it comes near: what is out of sight waits on both.
      const box = el.getBoundingClientRect()
      if (box.top > innerHeight || box.bottom < 0) return []
      const own = clocks([...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ')), label = clocks(el.getAttribute('aria-label') ?? '')
      const row = pieces(el.closest('li, .message, [data-nav], [data-id], a, button')).slice(0, 60)
      return own || label ? [`${label && `[${label}] `}${own}   (in: ${row})`] : []
    })
  })
  const said = await agree(p)
  // Shut again: the inbox and the panels by the same way, whatever has the focus.
  await p.keyboard.press('Escape')
  await pause(200)
  await p.evaluate(() => document.querySelector<HTMLElement>('.side-panel [aria-label="Close panel"], .side-panel [aria-label="Close"]')?.click())
  await pause(150)
  return { lines, said }
}

/** Everything drawn, in parts: each row, message, button and line with its classes, labels, marks and words. */
export const drawn = (p: Page) => p.evaluate(() => {
  // What he does to a row himself, and what a page says to its own code.
  const OWN = /^(data-(press|live-rows|row-action|reply|scrolling|wheeling|placed|instant|nav|held|lit.*|prepending|at|tip|visible|unseen|rests)|aria-(expanded|hidden|haspopup|live|controls|posinset|setsize)|title)$/
  const STATES = /^(last-read|hover|focus|pressed|still|arriv.*|enter.*|leav.*|new-row|settled|glide.*|lit|flash)$/
  // How long something goes on, or since when: the clock's own.
  const clocks = (s: string) => s.replace(/\s+/g, ' ').trim().replace(/\b\d+ ?(ms|s|m|h|d|min|mins|sec|secs|seconds?|minutes?|hours?)\b/g, '#').replace(/(# ?)+/g, '# ').replace(/just now|now$/, '# ').trim()
  const hash = (s: string) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36) }
  const tell = (el: Element): string => {
    if (!(el as HTMLElement).checkVisibility()) return ''
    if (el.tagName === 'svg' || el.tagName === 'SVG') return `<${(el.getAttribute('class') ?? '').trim()} ${hash(el.innerHTML)}>`
    const cls = [...el.classList].filter((c) => !STATES.test(c)).sort().join('.')
    const attrs = [...el.attributes].filter((a) => /^(data-|aria-)/.test(a.name) && !OWN.test(a.name)).map((a) => `${a.name}=${clocks(a.value)}`).sort().join(' ')
    const inner = [...el.childNodes].map((n) => (n.nodeType === 3 ? clocks(n.textContent ?? '') : n.nodeType === 1 ? tell(n as Element) : '')).filter(Boolean).join(' ')
    return `${cls || el.tagName.toLowerCase()}${attrs && `[${attrs}]`}${inner && `{${inner}}`}`
  }
  const out: Record<string, string> = { title: document.title }
  const all = (sel: string) => [...document.querySelectorAll(sel)]
  all('.rail-item').forEach((el) => { out[`server ${el.getAttribute('aria-label')}`] = tell(el) })
  const rows = all('.channel-list [data-nav]')
  out['order of the list'] = rows.map((el) => el.getAttribute('data-nav')).join(' ')
  for (const el of rows) out[`row ${el.getAttribute('data-nav')} ${el.querySelector('.channel-name')?.textContent}`] = tell(el)
  out['list, all but its rows'] = all('.channel-list h3, .channel-list .older, .channel-list .tree-more').map(tell).filter(Boolean).join(' ')
  for (const el of all('.user-panel button')) out[`below the list: ${el.className.replace(/icon-button/, '').trim()}`] = `${clocks(el.getAttribute('aria-label') ?? '')} ${tell(el)}`
  const header = document.querySelector('.app > .chat .chat-header')
  if (header) out['header'] = tell(header)
  const list = document.querySelector('.app > .chat .messages')
  const messages = all('.app > .chat .messages .message').slice(-14)
  out['last messages'] = messages.map((el) => el.id).join(' ')
  // His line for new messages stands where he came in, and what is under it begins with its writer.
  for (const el of messages) out[`message ${el.id}`] = el.previousElementSibling?.matches('.new-divider') ? 'under his line' : tell(el)
  for (let el = list?.nextElementSibling; el; el = el.nextElementSibling) out[`under the chat: ${[...el.classList].filter((c) => !STATES.test(c))[0] ?? el.tagName}`] = tell(el)
  if (list) out['stands at the end'] = String(list.scrollHeight - list.scrollTop - list.clientHeight < 60)
  return out
})
export type Drawn = Awaited<ReturnType<typeof drawn>>

// What a page has asked the hub and has no answer to yet, by page.
const asked = new WeakMap<Page, Set<Request>>()
function quiet(p: Page) {
  const open = new Set<Request>()
  asked.set(p, open)
  p.on('request', (r) => { if (r.url().includes('/client/')) open.add(r) })
  const over = (r: Request) => void open.delete(r)
  p.on('requestfinished', over)
  p.on('requestfailed', over)
}
/** Nothing on its way and nothing changing any more. */
export async function atRest(p: Page, still = 700, most = 15_000, tries = 3): Promise<void> {
  for (let i = 0; i < 40 && asked.get(p)?.size; i++) await pause(250)
  await p.evaluate(({ still, most }) => new Promise<void>((done) => {
    let timer = setTimeout(over, still)
    const end = setTimeout(over, most)
    const see = new MutationObserver((all) => { if (all.some((m) => !(m.target instanceof Element && m.target.closest('.num, time')))) { clearTimeout(timer); timer = setTimeout(over, still) } })
    see.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })
    function over() { see.disconnect(); clearTimeout(timer); clearTimeout(end); done() }
  }), { still, most })
  if (tries && asked.get(p)?.size) await atRest(p, still, most, tries - 1)
}

/** One page, one moment: what the open place and the list beside it say of the same chat. What they say differently. Whoever adds a
 *  place that shows a chat's name, state or news adds how it is read. */
export const agree = (p: Page) => p.evaluate(() => {
  type Said = { name?: string | undefined; state?: string; unread?: boolean; mentions?: number }
  // As it is read out: what is drawn twice for a look counts once.
  const words = (el: Element | null | undefined): string | undefined => el ? [...el.childNodes].map((n): string => (n.nodeType === 3 ? n.textContent! : n instanceof Element && n.getAttribute('aria-hidden') !== 'true' ? words(n)! : '')).join('').replace(/\s+/g, ' ').trim() : undefined
  const number = (el: Element) => Number(/^\d+/.exec(words(el.querySelector('.badge')) ?? '')?.[0] ?? 0)
  // The words of state-words.ts, and the marks that stand for them.
  const STATES: Array<[RegExp, string]> = [[/^(needs you|waiting$)/i, 'needs you'], [/^(failed|waiting to retry)/i, 'failed'], [/^(working|busy$)/i, 'working'], [/^(in the )?background/i, 'in the background'], [/^(was |unheard)/i, 'was working']]
  const state = (said: string | null | undefined) => STATES.find(([form]) => form.test(said ?? ''))?.[1] ?? 'nothing'
  const mark = (el: Element) => state([...el.querySelector('.st')?.classList ?? []].filter((c) => c !== 'st')[0])
  const all = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)]
  const list = new Map<string, Said>(), byName = new Map<string, string | null>()
  for (const el of all('.channel-list [data-thread-row][data-nav]')) {
    const id = el.dataset['nav']!, name = words(el.querySelector('.channel-name'))
    list.set(id, { name, state: state(el.getAttribute('aria-description')), unread: el.classList.contains('unread'), mentions: number(el) })
    if (name) byName.set(name, byName.has(name) ? null : id)
  }
  const places: Array<[string, string | null | undefined, Said]> = [
    ...all('.panel-thread[data-thread]').map((el): [string, string, Said] => {
      const open = el.querySelector('.thread-open')!, said = open.getAttribute('aria-description')
      return ['Threads', el.dataset['thread']!, { name: words(open.querySelector('b')), state: state(said), unread: /unread/i.test(said ?? '') }]
    }),
    ...all('.ov-main[data-opens]').map((el): [string, string, Said] => ['Agents', el.dataset['opens']!, { name: words(el.querySelector('.ov-title')), state: mark(el) }]),
    // Its rows have no address, only a name; the chat he is in is not among them.
    ...all('.switcher-item').map((el): [string, string | null | undefined, Said] => ['the switcher', byName.get(words(el.querySelector('.switcher-label')) ?? ''), { state: mark(el), unread: el.classList.contains('unread'), mentions: number(el) }]),
    ...all('.app > .chat .chat-header .chat-title').map((el): [string, string | undefined, Said] => ['the header', location.hash.split('/')[2]?.split('?')[0], { name: words(el.querySelector('.title-text, b, h1, h2') ?? el) }]),
  ]
  const out: string[] = []
  for (const [place, id, said] of places) {
    const row = id && list.get(id)
    if (row) for (const fact of Object.keys(said) as Array<keyof Said>) if (said[fact] !== undefined && said[fact] !== row[fact]) out.push(`${fact} of ${row.name}: ${place} says ${String(said[fact])}, the list ${String(row[fact])}`)
  }
  return { out, read: places.filter(([, id]) => id && list.has(id)).length }
})

export type Find = { page: string; chat: string; part: string; lived: string | undefined; fresh: string | undefined }
const unlike = (page: string, chat: string, said: Awaited<ReturnType<typeof agree>>): Find[] => {
  agreed += said.read
  return said.out.map((part) => ({ page, chat, part: `two answers: ${part}`, lived: undefined, fresh: undefined }))
}
/** How often a place was held against the list, so that a judge who reads nothing is noticed. */
export let agreed = 0
/** What `one` draws otherwise than a page opened now, at the same address. */
export async function judge(day: Day, one: Lived, doors = false): Promise<Find[]> {
  await atRest(one.p)
  const lived = await drawn(one.p)
  // The same device, opened again: what it keeps for itself comes along.
  const own = await one.p.evaluate(() => Object.fromEntries(Object.entries(localStorage)))
  const fresh = await day.f.page(one.size, own, { touch: one.size === 'phone' || (typeof one.size === 'object' && one.size.width < 1200), motion: true })
  quiet(fresh)
  try {
    await day.f.go(fresh, `#/c/${one.chat}`)
    await atRest(fresh)
    const now = await drawn(fresh), again = await drawn(one.p)
    // Only what the page went on showing: the hub may have said something while the other opened.
    const finds = [...new Set([...Object.keys(again), ...Object.keys(now)])].filter((part) => again[part] !== now[part] && lived[part] === again[part] && ![again[part], now[part]].includes(HIS_LINE))
      .map((part) => ({ page: one.name, chat: one.chat, part, lived: again[part], fresh: now[part] }))
    if (doors) for (const door of DOORS) {
      // One after the other: opening one can mark something as read for both.
      const a = await behind(one.p, door), b = await behind(fresh, door)
      if (!a || !b) continue
      for (const [p, { said }] of [[one.p, a], [fresh, b]] as const) finds.push(...unlike(p === fresh ? `${one.name}, just opened` : one.name, one.chat, said))
      if (a.lines.join('\n') === b.lines.join('\n')) continue
      const only = (x: string[], y: string[]) => { const left = [...y]; return x.filter((l) => { const i = left.indexOf(l); if (i >= 0) left.splice(i, 1); return i < 0 }).slice(0, 12).join('\n           ') }
      // The same lines, in another order: the first places that differ.
      const moved = (x: string[], y: string[]) => x.map((l, i) => (l === y[i] ? '' : `${i}: ${l}`)).filter(Boolean).slice(0, 12).join('\n           ')
      finds.push({ page: one.name, chat: one.chat, part: `behind ${nameOf(door)}`, lived: `\n           ${only(a.lines, b.lines) || moved(a.lines, b.lines)}`, fresh: `\n           ${only(b.lines, a.lines) || moved(b.lines, a.lines)}` })
    }
    if (doors && one.size === 'desktop') for (const p of [one.p, fresh]) {
      await p.keyboard.press('Control+k')
      await p.locator('.switcher-item').first().waitFor({ timeout: 5000 }).catch(() => undefined)
      finds.push(...unlike(p === fresh ? `${one.name}, just opened` : one.name, one.chat, await agree(p)))
      await p.keyboard.press('Escape')
    }
    return finds
  } finally { await fresh.context().close() }
}
/** The part of two drawings in which they differ. */
export const apart = (a = '(not there)', b = '(not there)') => {
  let i = 0, j = 0
  while (i < a.length && a[i] === b[i]) i++
  while (j < Math.min(a.length, b.length) - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++
  const cut = (s: string) => `${s.slice(Math.max(0, i - 60), i)}⟦${s.slice(i, s.length - j).slice(0, 260)}⟧${s.slice(s.length - j).slice(0, 40)}`
  return `lived ${cut(a)}\n         fresh ${cut(b)}`
}
