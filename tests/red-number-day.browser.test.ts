// The red numbers of an open page, and the one on the icon of an app that is closed, are those the hub counts, whatever comes at the same time: a mention sent, edited in or out,
// deleted, read, marked unread or dismissed on another device, chats that come and go, rights that change, a line that is late
// or lost, answers that come after what happened since. Drawn by a seed. RED_SEEDS=1,2 RED_ROUNDS=40 RED_LOG=<file>.
import fs from 'node:fs'
import { expect, test } from 'vitest'
import type { Message, TextChannel, ThreadChannel } from 'discord.js'
import type { Page, WebSocketRoute } from 'playwright-core'
import { generateSnowflake } from 'discord-digital-twin/src/snowflake'
import { behaviour, startFold } from './fold-kit.ts'
import { appSocket } from './app-socket.ts'
import { pairedDevice, waitFor } from './helpers.ts'
import { random } from './lived-kit.ts'

const SEEDS = (process.env['RED_SEEDS'] ?? '1').split(',').map(Number), ROUNDS = Number(process.env['RED_ROUNDS'] ?? 6), LOG = process.env['RED_LOG']
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
type Chat = { at: ThreadChannel; name: string; sent: Message[]; archived?: boolean }

test.skipIf(!behaviour).each(SEEDS)('every red number is the hub’s after all that can cross on the way (%i)', async (seed) => {
  const f = await startFold(), r = random(seed), me = `<@${f.owner}>`, wrong: string[] = [], log = (text: string) => { if (LOG) fs.appendFileSync(LOG, `${text}\n`) }
  try {
    const kimaki = f.demo.kimaki as TextChannel, other = await pairedDevice(f.hub, 'elsewhere'), guild = f.hub.options.config.guildId
    const kim = (await other.json(`/client/guilds/${guild}/invites`, { method: 'POST', json: { username: 'kim' } })).user.id as string
    const dm = (await other.json('/client/dms', { method: 'POST', json: { user_id: kim } })).id as string
    const chats: Chat[] = [], said: string[] = [], dismissed: string[][] = []
    const make = async (name: string) => { const at = await kimaki.threads.create({ name }) as ThreadChannel, c: Chat = { at, name, sent: [] }; c.sent.push(await at.send(`Begun: ${name}`)); chats.push(c); return c }
    for (let i = 0; i < 9; i++) await make(`Pier ${i}`)
    const app = await appSocket(f.hub, (await f.hub.store.createDevice('closed', null, 'app')).id)
    app.say('alerts.hello', { v: 1, badge: 1 })
    const mine = (path: string, method: string, json: object) => other.json(path, { method, json }).catch((error) => { if (!/\b(404|409|400)\b/.test(String(error))) throw error })

    const pages: Array<{ p: Page; late: number; behind: number; away: boolean; lines: Set<WebSocketRoute>; chat: string }> = []
    for (let i = 0; i < 2; i++) {
      const p = await f.page('desktop'), one = { p, late: 0, behind: 0, away: false, lines: new Set<WebSocketRoute>(), chat: chats[i]!.at.id }
      await p.routeWebSocket('**/client/events', (page) => {
        if (one.away) return void page.close({ code: 1001 })
        const hub = page.connectToServer()
        one.lines.add(page)
        let last = 0
        // Late, and still in its order.
        hub.onMessage((m) => { last = Math.max(last, Date.now() + one.behind * Math.random()); setTimeout(() => { if (one.lines.has(page)) page.send(m) }, last - Date.now()) })
      })
      await p.route('**/client/**', async (route) => {
        if (one.away) return route.abort().catch(() => {})
        if (!one.late || route.request().method() !== 'GET') return route.fallback()
        const response = await route.fetch().catch(() => null)
        await pause(one.late * Math.random())
        await (response ? route.fulfill({ response }) : route.abort()).catch(() => {})
      })
      await f.go(p, `#/c/${one.chat}`)
      pages.push(one)
    }

    const EVENTS: Record<string, [number, (c: Chat) => Promise<unknown>]> = {
      mentions: [14, async (c) => c.sent.push(await c.at.send(`${me} which lamp?`))],
      says: [8, async (c) => c.sent.push(await c.at.send('The tide is out.'))],
      'edits in': [12, async (c) => r.of(c.sent).edit(`For ${me} to see.`)],
      'edits out': [6, async (c) => r.of(c.sent).edit('For nobody.')],
      deletes: [6, async (c) => { if (c.sent.length > 1) await c.sent.splice(r.upTo(c.sent.length - 1), 1)[0]!.delete() }],
      'deletes several': [2, async (c) => { if (c.sent.length > 3) await mine(`/client/channels/${c.at.id}/messages/bulk-delete`, 'POST', { message_ids: c.sent.splice(1, 2).map((m) => m.id) }) }],
      'reads elsewhere': [6, (c) => mine('/client/read', 'PUT', { read: { [c.at.id]: r.of(c.sent.slice(-3)).id } })],
      'marks unread elsewhere': [4, (c) => mine('/client/read', 'PUT', { unread: { [c.at.id]: r.of(c.sent).id } })],
      'dismisses a chat': [3, async (c) => { const done = await mine('/client/mentions/dismiss', 'POST', { channel_id: c.at.id }); if (done?.message_ids?.length) dismissed.push(done.message_ids) }],
      'dismisses one': [3, async (c) => { const id = r.of(c.sent).id; await mine('/client/mentions/dismiss', 'POST', { message_ids: [id] }); dismissed.push([id]) }],
      'takes it back': [3, async () => { const ids = dismissed.pop(); if (ids) await mine('/client/mentions/restore', 'POST', { message_ids: ids }) }],
      writes: [2, (c) => mine(`/client/channels/${c.at.id}/messages`, 'POST', { content: 'I look later.' })],
      'is written to': [5, async () => { const id = generateSnowflake(); said.push(id); await f.hub.twin.mirrorMessage({ id, channelId: dm, authorId: kim, content: 'Are you there?', timestamp: new Date() } as Parameters<typeof f.hub.twin.mirrorMessage>[0]) }],
      'reads the direct chat': [2, async () => { if (said.length) await mine('/client/read', 'PUT', { read: { [dm]: r.of(said) } }) }],
      'a chat goes': [2, async (c) => { if (chats.length < 6 || pages.some((one) => one.chat === c.at.id)) return; chats.splice(chats.indexOf(c), 1); await c.at.delete() }],
      'a chat comes': [2, () => make(`Quay ${r.upTo(99)}`)],
      archives: [2, async (c) => { c.archived = !c.archived; await c.at.setArchived(c.archived) }],
      mutes: [2, (c) => mine(`/client/notifications/${c.at.id}`, 'PUT', { level: r.of(['all', 'mentions', 'nothing', null]), muted_until: null })],
      rights: [1, async () => f.hub.events.send('ACCESS_CHANGED', { guild_id: guild }, { userId: f.owner })],
      opens: [3, async () => { const one = r.of(pages); one.chat = r.of(chats).at.id; await one.p.evaluate((to) => { location.hash = to }, `#/c/${one.chat}`) }],
      'loses its line': [2, async () => { const one = r.of(pages); for (const line of [...one.lines]) { one.lines.delete(line); await line.close({ code: 1001 }).catch(() => {}) } }],
    }
    const bag = Object.entries(EVENTS).flatMap(([name, [n]]) => Array.from({ length: n }, () => name))
    const numbers = (p: Page) => p.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLElement>('.channel-list [data-thread-row][data-nav], .rail-item[href^="#/c/"]')].map((el) =>
      [el.dataset['nav'] ?? el.getAttribute('href')!.slice(4), Number(el.querySelector('.badge, .rail-badge')?.textContent ?? 0)])))
    // The row of the chat that is open shows none: the title counts it.
    const differ = async () => {
      const hub = (await other.json('/client/state')).mentions as Record<string, number>, name = (id: string) => (id === dm ? 'the direct chat' : chats.find((c) => c.at.id === id)?.name ?? id)
      // The whole: with the agents that wait for him, on the icon of the closed app and in the title of each page.
      const all = [...(await f.hub.iconNumbers.of(f.owner)).values()][0]!.badge, wholes = [app.numbers.at(-1) ?? 0, ...await Promise.all(pages.map(async ({ p }) => Number(/^\((\d+)\)/.exec(await p.title())?.[1] ?? 0)))]
      return [...wholes.flatMap((n, i) => (n === all ? [] : [`${i ? `the title of page ${i - 1}` : 'the icon of a closed app'}: ${n}, the hub ${all}`])), ...(await Promise.all(pages.map(async ({ p }, i) => Object.entries(await numbers(p)).filter(([id, n]) => n !== (hub[id] ?? 0) && !(id === pages[i]!.chat && !n)).map(([id, n]) => `page ${i}, ${name(id)}: ${n}, the hub ${hub[id] ?? 0}`)))).flat()]
    }

    for (let round = 0; round < ROUNDS; round++) {
      const played: string[] = [], going: Promise<unknown>[] = []
      for (const one of pages) { one.late = r.of([0, 0, 600, 1500]); one.behind = r.of([0, 0, 300, 1200]) }
      for (let i = 0; i < 24; i++) {
        const name = r.of(bag), c = r.of(chats)
        played.push(`${name} (${c.name})`)
        going.push(EVENTS[name]![1](c).catch((error: Error) => { if (!/Unknown (Message|Channel)|archived|10003|10008/i.test(error.message)) throw error }))
        // Some at once, some a moment later.
        await pause(r.of([0, 0, 20, 90]))
      }
      await Promise.all(going)
      for (const one of pages) one.late = one.behind = 0
      // At rest: alike, and still so a moment later.
      let found: string[] = []
      const left = await waitFor(async () => {
        if ((found = await differ()).length) return null
        await pause(800)
        return (found = await differ()).length ? null : 'none'
      }, { timeout: 15_000 }).catch(() => null)
      if (left && !found.length) { log(`${seed}.${round}: alike`); continue }
      wrong.push(...found.map((text) => `round ${round}: ${text}\n  after ${played.join(', ')}`))
      log(`${seed}.${round}: ${found.join(' | ')}\n   ${played.join(', ')}`)
      for (const { p } of pages) await p.reload()
    }
    expect(wrong).toEqual([])
  } finally { await f.stop() }
}, 20 * 60_000)
