// The Mentions page as one reading column: a group per chat, one line per mention, the same
// alert repeated day after day folded into one line with its count, and what asks him something
// first under "Needs you". Seeded like a real fortnight: a daily alert for two weeks, a watcher
// alert many times a day, a question with buttons, plain mentions in two servers, read and unread.
// FOLD_SHOTS=before|after takes the stills for the pair (fold-kit.ts).

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type TextChannel } from 'discord.js'
import { behaviour, ready, shots, stage, startFold, still, stills, type Fold, type Size } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'
import { waitsGrey } from './rules-kit.ts'

let f: Fold
let friendsGeneral = ''
let board = ''
const DAY = 86_400_000
const EPOCH = 1420070400000n
let bump = 0n
const snowflake = (ms: number) => (((BigInt(ms) - EPOCH) << 22n) | (bump++ & 0xfffn)).toString()

// A message from some days ago, as an import writes it: its own time, then indexed.
async function past(channelId: string, userId: string, content: string, ago: number) {
  const at = Date.now() - ago
  const id = snowflake(at)
  await f.hub.twin.simulateUserMessage({ id, channelId, userId, content })
  await f.hub.twin.prisma.message.update({ where: { id }, data: { timestamp: new Date(at) } })
  f.hub.search.queueIndex(id)
  return id
}

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const friends = await f.hub.store.addGuild('Friends')
  await f.hub.reload()
  friendsGeneral = (await f.hub.twin.prisma.channel.findMany({ where: { guildId: friends.id, type: 0 } }))[0]!.id
  const bot = f.demo.bot.user!.id
  const me = `<@${f.owner}>`
  const kimaki = f.demo.kimaki as TextChannel
  const boardThread = await kimaki.threads.create({ name: 'Tide board (auto-updated)' })
  const watch = await kimaki.threads.create({ name: 'Build box watcher' })
  const release = await kimaki.threads.create({ name: 'Release notes' })
  board = boardThread.id
  const backup = await kimaki.threads.create({ name: 'Nightly backup' })
  // Two weeks of the same daily alert, read; the watcher's alert many times a day, read.
  const read: Array<[string, string]> = []
  for (let d = 14; d >= 1; d--) read.push([board, await past(board, bot, `${me} ⚠️ Tide board health: the tide tables are ${d} days old (the daily refresh is failing), so "low water" alerts may be off.`, d * DAY - 3_600_000)])
  for (let h = 30; h >= 6; h -= 4) read.push([watch.id, await past(watch.id, bot, `${me} Watcher alert: no heartbeat from the build box for ${10 + (h % 7)} min (last seen ${String(h % 24).padStart(2, '0')}:1${h % 10}). It usually comes back by itself.`, h * 3_600_000)])
  read.push([release.id, await past(release.id, bot, `${me} Shall I rerun the flaky test before tagging?`, 2 * DAY)])
  read.push([friendsGeneral, await past(friendsGeneral, bot, `${me} the photos from Saturday are up`, 3 * DAY)])
  // A failure, three days ago and read: a red callout with the mention inside it, as Kimaki posts one.
  const failedAt = Date.now() - 3 * DAY
  const failed = snowflake(failedAt)
  await f.hub.twin.simulateUserMessage({ id: failed, channelId: backup.id, userId: bot, content: '' })
  await f.hub.twin.prisma.message.update({ where: { id: failed }, data: { timestamp: new Date(failedAt), components: JSON.stringify([{ type: 17, accent_color: 0xef4444, components: [{ type: 10, content: `${me} Backup did not finish: the disk is full.` }] }]) } })
  f.hub.search.queueIndex(failed)
  read.push([backup.id, failed])
  await f.hub.search.flush()
  // The first window pairs a device over Node's fetch. After the long seeding above (slow on a
  // starved machine), the hub may already have closed the idle keep-alive socket fetch reuses:
  // the pairing is tried once more on a reset, which says nothing about the page.
  const first = await f.page().catch((e: Error & { cause?: { code?: string } }) => (e.cause?.code === 'ECONNRESET' ? f.page() : Promise.reject(e)))
  await f.go(first, NO_CHAT)
  await first.context().close()
  for (const [c, m] of read) await f.hub.store.setRead(f.owner, [[c, m]])
  // Old and never read: two FYIs in one chat; in another, a question with an FYI after it.
  const checks = await kimaki.threads.create({ name: 'Site checks' })
  const cache = await kimaki.threads.create({ name: 'Cache size' })
  await past(checks.id, bot, `${me} Uptime check passed for the docs site`, 4 * DAY)
  await past(checks.id, bot, `${me} Link checker found nothing new`, 3 * DAY)
  await past(cache.id, bot, `${me} Shall I raise the cache size?`, 5 * DAY)
  await past(cache.id, bot, `${me} Cache hit rate is 91% this week`, 3 * DAY)
  // Today, unread: the alert again, a question with buttons, and plain mentions in both servers.
  await boardThread.send(`${me} ⚠️ Tide board health: the tide tables are 15 days old (the daily refresh is failing), so "low water" alerts may be off.`)
  await release.send({
    content: `${me} The notes are drafted. Which branch should the release go out from?`,
    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId('main').setLabel('main').setStyle(ButtonStyle.Primary), new ButtonBuilder().setCustomId('next').setLabel('next').setStyle(ButtonStyle.Secondary))],
  })
  await f.demo.website.send(`${me} the deploy needs your login`)
  await f.hub.twin.simulateUserMessage({ channelId: friendsGeneral, userId: bot, content: `${me} are you around tonight?` })
  await f.hub.search.flush()
  await f.hub.events.flush()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

// The folding and grouping cases look at every line: All. The density cases set their own.
async function open(size: Size = { width: 2000, height: 1125 }, storage: Record<string, string> = { mentionsDensity: 'all' }, touch?: boolean) {
  const p = await f.page(size, storage, touch === undefined ? {} : { touch })
  await p.route('**/client/services', (r) => r.fulfill({ json: { available: false, services: [] } }))
  await f.go(p, '#/inbox')
  // A phone's Inbox is Discord's Notifications page: its rows, not the Mentions page's.
  await p.locator('.mentions-page :is(.cm-row, .mention-row), .inbox-panel .notif').first().waitFor()
  return p
}
// A case that marks something read puts the hub's read positions back after it (its page closed
// and the batched read sent), so the cases after it see the same unread lines.
async function keepingReads(run: () => Promise<void>) {
  const before = await f.hub.store.readState(f.owner)
  try {
    await run()
  } finally {
    await new Promise((done) => setTimeout(done, 800))
    const after = await f.hub.store.readState(f.owner)
    const back = Object.keys({ ...before, ...after }).filter((id) => before[id] !== after[id]).map((id): [string, string] => [id, before[id] ?? '0'])
    await f.hub.store.setRead(f.owner, back)
  }
}
const rows = (p: Page) => p.locator('.mentions-page .cm-row')
const row = (p: Page, text: string | RegExp) => rows(p).filter({ hasText: text })

test.skipIf(!behaviour)('one reading column at 2000px: groups by chat, one line per mention, no grid', async () => {
  const p = await open()
  const column = await p.locator('.mentions-page').boundingBox()
  // Inbox has two 16px gutters inside its 562px shell and border; a scrollbar stands in the second.
  expect(Math.round(column!.width)).toBe(528)
  // One column: every line starts at the same place (the Needs you card insets its lines by 4px).
  const lefts = await rows(p).evaluateAll((els) => els.map((e) => e.getBoundingClientRect().left))
  expect(Math.max(...lefts) - Math.min(...lefts)).toBe(0)
  // Every line is one line high (the opened one aside): 20px text plus its padding.
  for (const h of await rows(p).evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) expect(h).toBeLessThanOrEqual(36)
  // The place first, its server after it.
  const place = (text: string) => p.locator('.cm-group', { has: p.locator('.cm-row', { hasText: text }) })
  expect(await place('are you around tonight?').locator('.cm-place').textContent()).toBe('#general')
  expect(await place('are you around tonight?').locator('.cm-server').textContent()).toBe('Friends')
  expect(await place('Tide board health').locator('.cm-place').textContent()).toBe('#kimaki › Tide board (auto-updated)')
  // One right column: every time ends on the same edge, inside the Needs you cards and out, and
  // each chat's Mark read ends on it too.
  const rights = (sel: string) => p.locator(sel).evaluateAll((els) => els.filter((e) => e.getClientRects().length).map((e) => Math.round(e.getBoundingClientRect().right)))
  expect(new Set(await rights('.cm-time')).size).toBe(1)
  expect(new Set(await rights('.cm-group-head .cm-read')).size).toBe(1)
  // The actions that come over a line end on that edge as well, 8px in from the line's own.
  const ends = await rights('.mentions-page .cm-actions'), [time] = await rights('.cm-time')
  expect([...new Set(ends)]).toEqual([time! + 8])
  // The chat's Mark read ends there too: no hidden button keeps it off the edge.
  expect((await rights('.cm-group-head .cm-read'))[0]).toBe(time)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('the same alert every day is one line with its count; opened, it lists the rest', async () => {
  const p = await open()
  const alert = row(p, 'Tide board health')
  await expect.poll(() => alert.count()).toBe(1)
  expect(await alert.locator('.cm-count').textContent()).toBe('15×')
  expect(await alert.locator('.cm-count').getAttribute('title')).toMatch(/^15 times, the latest /)
  const watcher = row(p, 'Watcher alert')
  expect(await watcher.count()).toBe(1)
  expect(await watcher.locator('.cm-count').textContent()).toBe('7×')
  await alert.locator('.cm-main').click()
  expect(await alert.locator('.cm-main').getAttribute('aria-expanded')).toBe('true')
  await expect.poll(() => alert.locator('.cm-repeat').count()).toBe(14)
  expect(await alert.locator('.cm-body').textContent()).toContain('15 days old')
  // He is named as the chat names him, on the line and opened.
  expect(await alert.locator('.cm-text').textContent()).toMatch(/^@owner ⚠️ Tide board/)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('what asks him comes first: buttons or a question, unread; an answered question does not', async () => {
  const p = await open()
  const needs = p.locator('.cm-section.needs')
  await needs.waitFor()
  expect(await waitsGrey(p)).toEqual({ said: 1, wrong: [] })
  expect(await p.locator('.cm-section').first().getAttribute('class')).toContain('needs')
  expect(await needs.locator('.cm-row').count()).toBe(3)
  await needs.locator('.cm-row', { hasText: 'Shall I raise the cache size?' }).waitFor()
  await needs.locator('.cm-row', { hasText: 'Which branch should the release go out from?' }).waitFor()
  await needs.locator('.cm-row', { hasText: 'are you around tonight?' }).waitFor()
  expect(await needs.locator('.cm-row', { hasText: 'rerun the flaky test' }).count()).toBe(0)
  expect(await needs.locator('.cm-row', { hasText: 'Tide board' }).count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a line reaches the edge of its card; on hover Mark read and Jump come over its end, and nothing on it or its neighbours moves', async () => {
  await keepingReads(async () => {
    const p = await open()
    const line = row(p, 'Tide board health')
    const visible = (sel: string) => line.locator(sel).evaluate((e) => getComputedStyle(e).visibility)
    // Where every line's parts are, hovered or not: text, count, time, actions.
    const layout = () => p.locator('.mentions-page .cm-row').evaluateAll((els) => els.map((e) => ['.cm-text', '.cm-count', '.cm-time', '.cm-actions', '.cm-jump'].map((sel) => {
      const el = e.querySelector(sel)
      if (!el) return '-'
      const r = el.getBoundingClientRect()
      return `${Math.round(r.left)},${Math.round(r.top - e.getBoundingClientRect().top)},${Math.round(r.right)}`
    }).join(' ')))
    expect(await visible('.cm-meta')).toBe('visible')
    expect(await visible('.cm-actions')).toBe('hidden')
    // No room is kept empty for them: the time ends where the line does.
    expect(await line.evaluate((e) => Math.round(e.getBoundingClientRect().right - e.querySelector('.cm-time')!.getBoundingClientRect().right))).toBe(8)
    const before = await layout()
    await line.hover()
    await expect.poll(() => visible('.cm-actions')).toBe('visible')
    expect(await visible('.cm-meta')).toBe('visible')
    expect(await layout()).toEqual(before)
    // What lies under them does not show through.
    expect(await line.evaluate((e) => { const time = e.querySelector('.cm-time')!.getBoundingClientRect(); return Boolean(document.elementFromPoint(time.right - 4, time.top + 8)?.closest('.cm-actions')) })).toBe(true)
    // The time and the line's name share a baseline.
    const base = (sel: string) => line.locator(sel).evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); const b = r.getBoundingClientRect(); return Math.round(b.bottom) })
    expect(Math.abs((await base('.cm-time')) - (await base('.cm-author')))).toBeLessThanOrEqual(2)
    await line.getByRole('button', { name: 'Mark read' }).click()
    await expect.poll(() => line.evaluate((e) => e.classList.contains('unread'))).toBe(false)
    await p.context().close()
  })
}, 60_000)

test.skipIf(!behaviour)('read lines fade; Mark read reads the chat; Jump opens the message', async () => {
  await keepingReads(async () => {
    const p = await open()
    const opacity = (text: string) => row(p, text).evaluate((e) => getComputedStyle(e).opacity)
    expect(await opacity('Watcher alert')).toBe('0.6')
    expect(await opacity('the deploy needs your login')).toBe('1')
    const group = p.locator('.cm-group', { has: p.locator('.cm-row', { hasText: 'the deploy needs your login' }) })
    await group.hover()
    const cross = group.locator('.cm-dismiss-group'), stood = await cross.boundingBox()
    await group.locator('.cm-read').click()
    await expect.poll(() => opacity('the deploy needs your login')).toBe('0.6')
    expect(await cross.boundingBox(), 'Dismiss all here does not come under a second press').toEqual(stood)
    expect(await group.locator('.cm-read').count()).toBe(0)
    await row(p, 'Tide board health').hover()
    await row(p, 'Tide board health').locator('.cm-jump').click()
    await expect.poll(() => p.evaluate(() => location.hash)).toBe(`#/c/${board}`)
    await p.context().close()
  })
}, 60_000)

test.skipIf(!behaviour)('the Inbox column stays centred in its panel at every desktop width; expanded text fits', async () => {
  const widths: number[] = []
  for (const [width, height] of [[1440, 900], [1920, 1080], [2335, 1300], [2337, 1300], [2574, 1447]] as const) {
    const at = await open({ width, height })
    widths.push((await at.locator('.mentions-page').boundingBox())!.width)
    await at.context().close()
  }
  expect(widths.map(Math.round)).toEqual([528, 528, 528, 528, 528])
  expect(widths[3]! - widths[2]!).toBeLessThan(1.5)
  const p = await open({ width: 3840, height: 2160 })
  const lane = (await p.locator('.inbox-panel').boundingBox())!
  const column = (await p.locator('.mentions-page').boundingBox())!
  expect(Math.round(column.width)).toBe(528)
  expect(Math.abs((column.x - lane.x) - (lane.x + lane.width - column.x - column.width))).toBeLessThanOrEqual(16)
  const alert = row(p, 'Tide board health')
  await alert.locator('.cm-main').click()
  expect((await alert.locator('.cm-body').boundingBox())!.width).toBeLessThanOrEqual(column.width)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('density: Hide routine by default, Focus only what needs him, All everything; kept on this device', async () => {
  const p = await open(undefined, {})
  const density = p.getByRole('radiogroup', { name: 'Show' })
  expect(await density.getByRole('radio', { checked: true }).textContent()).toBe('Hide routine')
  // The chosen one has the accent, over its line.
  const ink = (name: string) => density.getByRole('radio', { name }).evaluate((e) => getComputedStyle(e).color)
  expect(await ink('Hide routine')).not.toBe(await ink('All'))
  // The daily alert (15) and the watcher (7) are routine; the rest shows.
  expect(await row(p, 'Tide board health').count()).toBe(0)
  expect(await row(p, 'Watcher alert').count()).toBe(0)
  await row(p, 'the deploy needs your login').waitFor()
  await row(p, 'rerun the flaky test').waitFor()
  expect(await p.locator('.cm-hidden').textContent()).toBe('2 routine alerts hidden · Show all')
  await density.getByRole('radio', { name: 'Focus' }).click()
  await expect.poll(() => p.locator('.cm-section.needs .cm-row').count()).toBe(3)
  // A read question and a read failure still show: what asks him is never hidden.
  expect(await rows(p).allTextContents()).toHaveLength(5)
  await row(p, 'rerun the flaky test').waitFor()
  expect(await row(p, 'the deploy needs your login').count()).toBe(0)
  await p.reload()
  await f.go(p, '#/inbox')
  await p.locator('.mentions-page .cm-row').first().waitFor()
  expect(await density.getByRole('radio', { checked: true }).textContent()).toBe('Focus')
  await p.locator('.cm-hidden').getByRole('button', { name: 'Show all' }).click()
  await expect.poll(() => row(p, 'Tide board health').count()).toBe(1)
  expect(await p.evaluate(() => localStorage.getItem('mentionsDensity'))).toBe('all')
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a failure shows in every mode, with a red dot, never faded', async () => {
  const p = await open(undefined, { mentionsDensity: 'focus' })
  const failure = row(p, 'Backup did not finish')
  await failure.waitFor()
  expect(await failure.getAttribute('class')).toContain('failed')
  expect(await failure.evaluate((e) => getComputedStyle(e).opacity)).toBe('1')
  expect(await failure.locator('.cm-dot').evaluate((e) => getComputedStyle(e).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)')
  for (const mode of ['Hide routine', 'All']) {
    await p.getByRole('radio', { name: mode }).click()
    await failure.waitFor()
  }
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('Clear old FYI reads the old ones that ask nothing; a question stays, and Undo puts it all back', async () => {
  const p = await open()
  const clear = p.getByRole('button', { name: /^Clear old FYI/ })
  expect(await clear.textContent()).toBe('Clear old FYI 2')
  const unreadOf = (text: string) => row(p, text).evaluate((e) => e.classList.contains('unread'))
  expect(await unreadOf('Uptime check passed')).toBe(true)
  await clear.click()
  await expect.poll(() => unreadOf('Uptime check passed')).toBe(false)
  expect(await unreadOf('Link checker found nothing new')).toBe(false)
  // In the chat with an unread question, the FYI after it stays: reading it would read the question.
  expect(await unreadOf('Shall I raise the cache size?')).toBe(true)
  expect(await unreadOf('Cache hit rate')).toBe(true)
  // Today's FYI and the read failure are untouched.
  expect(await unreadOf('the deploy needs your login')).toBe(true)
  const toast = p.locator('.cm-toast', { hasText: 'Cleared 2 old FYI mentions' })
  await toast.waitFor()
  expect(await p.getByRole('button', { name: 'Undo clear' }).count()).toBe(1)
  await toast.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(() => unreadOf('Uptime check passed')).toBe(true)
  // On the hub too: after a reload they are unread, and can be cleared again.
  await p.waitForTimeout(600)
  await p.reload()
  await f.go(p, '#/inbox')
  await row(p, 'Uptime check passed').waitFor()
  expect(await unreadOf('Link checker found nothing new')).toBe(true)
  expect(await clear.textContent()).toBe('Clear old FYI 2')
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('old FYI fades below read ones, unread or not; questions, failures and today stay', async () => {
  const p = await open()
  const opacity = (text: string) => row(p, text).evaluate((e) => getComputedStyle(e).opacity)
  expect(await opacity('Uptime check passed')).toBe('0.4') // unread, 4 days
  expect(await opacity('the photos from Saturday are up')).toBe('0.4') // read, 3 days
  expect(await opacity('rerun the flaky test')).toBe('0.6') // a read question: read, not old
  expect(await opacity('Shall I raise the cache size?')).toBe('1') // an unread question, 5 days
  expect(await opacity('Backup did not finish')).toBe('1') // a failure
  expect(await opacity('the deploy needs your login')).toBe('1') // today, unread
  expect(await row(p, 'Uptime check passed').locator('.cm-dot.on').count()).toBe(1)
  await row(p, 'Uptime check passed').hover()
  await expect.poll(() => opacity('Uptime check passed')).toBe('1')
  await p.context().close()
}, 60_000)

// A phone's and a touch tablet's Inbox has no Mentions page and so no server chooser (as Discord's
// Notifications; the tablet's in the bell's popover): the switch is
// taken on a computer, and the touch surfaces keep the late read's half of it.
const TABLET = { width: 820, height: 1180 }
for (const size of ['desktop', 'tablet', 'phone'] as const) for (const theme of ['vocorum', 'dark'] as const) {
  test.skipIf(!ready)(`server switch during a delayed mention refresh, ${size} ${theme}`, async () => {
    const p = await open(size === 'tablet' ? TABLET : size, { mentionsDensity: 'all', theme }, size === 'tablet' || undefined)
    const touch = size !== 'desktop'
    const rows = (p: Page) => p.locator(touch ? '.inbox-panel .notif' : '.mentions-page .cm-row')
    const row = (p: Page, text: string) => rows(p).filter({ hasText: text })
    const gate = Promise.withResolvers<void>()
    const captured = Promise.withResolvers<string>()
    try {
      await p.route('**/client/inbox', async route => {
        const response = await route.fetch()
        const { mentions } = await response.json()
        captured.resolve(mentions.find((m: { message: { content: string } }) => m.message.content.includes('are you around tonight?')).message.id)
        await gate.promise
        await route.fulfill({ response })
      })
      f.hub.events.send('MENTIONS_RESTORED', { message_ids: [], mentions: { [friendsGeneral]: 1 } })
      const id = await captured.promise
      if (!touch) {
        await p.getByRole('button', { name: 'Server: All servers' }).click()
        await p.getByRole('menuitemradio', { name: 'Friends' }).click()
      }
      f.hub.events.send('MENTIONS_DISMISSED', { message_ids: [id], mentions: {} })
      await f.hub.events.flush()
      await row(p, 'are you around tonight?').waitFor({ state: 'detached' })
      const landed = p.waitForResponse('**/client/inbox')
      gate.resolve()
      await (await landed).finished()
      await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      await rows(p).first().waitFor()
      if (stage) await p.screenshot({ path: `${shots}/${stage}-scope-${size}-${theme}.png`, animations: 'disabled' })
      expect(await row(p, 'are you around tonight?').count()).toBe(0)
      if (touch) expect(await row(p, 'the deploy needs your login').count()).toBe(1)
      else expect(await rows(p).count()).toBe(1)
    } finally { gate.resolve(); await p.context().close() }
  })
}

test.skipIf(!behaviour)('the server chooser and the 14 days stay', async () => {
  const p = await open()
  expect(await p.locator('.compact-scope').textContent()).toBe('All Servers · last 14 days')
  await p.getByRole('button', { name: 'Server: All servers' }).click()
  await p.getByRole('menuitemradio', { name: 'Friends' }).click()
  await expect.poll(() => rows(p).count()).toBe(2)
  expect(await p.locator('.cm-where').allTextContents()).toEqual(['#general', '#general'])
  expect(await p.locator('.cm-server').count()).toBe(0)
  await p.context().close()
}, 60_000)

// A phone's row is a Discord notification: who in its sentence with when beside it, what was
// said under them; nothing to press on it (no Actions), the quote to the row's end.
test.skipIf(!behaviour)('phone: who and when, then the first line; nothing runs off the side', async () => {
  const p = await open('phone')
  const rows = p.locator('.inbox-panel .notif')
  // Its agent waits for him: the mention, if it was there first, gives way to that row once the agents are known.
  const line = rows.filter({ hasText: 'Tide board health' }).filter({ hasText: 'is waiting for you' }).first()
  await line.waitFor()
  const [author, text] = await Promise.all([line.locator('.notif-line').boundingBox(), line.locator('.notif-quote').boundingBox()])
  expect(text!.y).toBeGreaterThan(author!.y + 10)
  // The time stands after the sentence, on its last line; the quote runs to the row's end.
  const [box, time] = await Promise.all([line.boundingBox(), line.locator('.notif-ago').boundingBox()])
  expect(box!.x + box!.width - (text!.x + text!.width)).toBeLessThanOrEqual(24)
  expect(time!.x + time!.width).toBeLessThanOrEqual(author!.x + author!.width)
  expect(Math.abs(time!.y + time!.height - author!.y - author!.height)).toBeLessThanOrEqual(3)
  expect(time!.y).toBeLessThan(text!.y)
  // No button is drawn on a row: each has only its Actions for a keyboard or VoiceOver, drawn nowhere (HoldRow).
  // Asked of all rows at once: the ones below the screen come a moment later.
  expect(await rows.evaluateAll((all) => all.length > 0 && all.every((row) => {
    const own = [...row.querySelectorAll('button')], r = own[0]?.getBoundingClientRect()
    return own.length === 1 && /^Actions for/.test(own[0]!.getAttribute('aria-label') ?? '') && r!.width <= 1 && r!.height <= 1
  }))).toBe(true)
  expect(await p.locator('.inbox-panel .panel-body').evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0)
  await p.context().close()
}, 60_000)

// The pair: the same moments on main and on this branch.
for (const [name, size] of [['1440', 'desktop'], ['phone', 'phone']] as const) {
  test.skipIf(!stills)(`stills: mentions at ${name}`, async () => {
    const p = await open(size, {})
    await p.waitForTimeout(600)
    await still(p, `mentions-${name}`)
    if (size !== 'phone') {
      const line = p.locator('.mentions-page :is(.cm-row, .mention-row)', { hasText: 'the deploy needs your login' })
      const box = (await line.boundingBox())!
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      await p.mouse.move(at.x, at.y)
      await still(p, `mentions-${name}-hover`, undefined, { pointer: at })
    }
    const focus = p.getByRole('radio', { name: 'Focus' })
    if (await focus.count()) {
      await focus.click()
      await still(p, `mentions-${name}-focus`)
      await p.getByRole('radio', { name: 'All' }).click()
      await still(p, `mentions-${name}-all`)
    }
    const clear = p.getByRole('button', { name: /^Clear old FYI/ })
    if (await clear.count()) {
      await clear.click()
      await p.locator('.cm-toast').waitFor()
      await still(p, `mentions-${name}-cleared`)
      await p.locator('.cm-toast').getByRole('button', { name: 'Undo' }).click()
      await p.waitForTimeout(600)
    }
    const alert = p.locator('.cm-row', { hasText: 'Tide board health' })
    if (await alert.count()) {
      await alert.locator('.cm-main').click()
      await still(p, `mentions-${name}-open`)
    }
    await p.context().close()
  }, 90_000)
}
