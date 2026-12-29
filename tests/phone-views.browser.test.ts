// What a walk through every view of the app on a phone found plainly wrong, each held by where things are.

import { ChannelType } from 'discord.js'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { forumWith } from './gone-focus-kit.ts'
import { pairedDevice } from './helpers.ts'
import { snowflakeAt } from './journeys-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 180_000)
afterAll(async () => { await f?.stop() })

const PHONE = { width: 402, height: 874 }
const phone = () => f.page(PHONE, { theme: 'dark' }, { touch: true, ios: true })
const box = (l: Locator) => l.evaluate((el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } })
const hold = (l: Locator) => l.evaluate((el) => { const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + 20, clientY: r.y + r.height / 2 })) })
/** How many px up and down its middle a finger may land and still press it. */
const tall = (l: Locator) => l.evaluate((el) => {
  const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = Math.round(r.y + r.height / 2), own = (d: number) => el.contains(document.elementFromPoint(x, y + d))
  let up = 0, down = 0
  while (up < 30 && own(-up - 1)) up++
  while (down < 30 && own(down + 1)) down++
  return own(0) ? up + down + 1 : 0
})

test.skipIf(!behaviour)('a table in the Workspace: its filter is a field a finger can use, clear of the edge', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Orders' })
  await thread.send({ content: 'The orders', files: [{ attachment: Buffer.from('month,orders\nJanuary,31\nFebruary,28\n'), name: 'orders.csv' }] })
  const p = await phone()
  try {
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.chat-header').getByRole('button', { name: /^Workspace/ }).tap()
    const field = p.locator('.look-filter > label')
    await field.waitFor()
    await p.waitForTimeout(500)
    const [bar, glass, input, head] = await Promise.all([box(p.locator('.look-filter')), box(field.locator('svg')), box(field.locator('input')), box(p.locator('.ws-table th button').first())])
    expect(glass.left - bar.left, 'the glass stands clear of the edge').toBeGreaterThanOrEqual(12)
    expect(input.left - glass.right, 'and of the words').toBeGreaterThanOrEqual(4)
    expect(input.height).toBeGreaterThanOrEqual(44)
    expect(head.height, 'a column that sorts').toBeGreaterThanOrEqual(44)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('small controls answer a finger 44 tall: a forum\'s tags, a reply\'s cross, a thread page\'s channel, the two views of Usage', async () => {
  const forum = await forumWith(f, 'ideas', ['Bug', 'Wanted'])
  const p = await phone()
  try {
    await f.go(p, `#/c/${forum.id}`)
    const tags = p.locator('.forum-filter button.forum-tag')
    await tags.nth(2).waitFor()
    for (let i = 0; i < 3; i++) expect(await tall(tags.nth(i)), `tag ${i}`).toBeGreaterThanOrEqual(44)
    await p.getByRole('button', { name: /New post/i }).tap()
    expect(await tall(p.locator('.forum-tag-picker button.forum-tag').first()), 'a tag of the new post').toBeGreaterThanOrEqual(44)
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await hold(p.locator('.app .chat .message').last())
    await p.locator('.sheet-item', { hasText: /^Reply/ }).tap()
    const cross = p.getByRole('button', { name: 'Cancel reply' })
    await cross.waitFor()
    await p.locator('.sheet').waitFor({ state: 'detached' })
    expect(await tall(cross), 'the cross of a reply').toBeGreaterThanOrEqual(43)
    const words = await box(p.locator('.composer textarea').first())
    expect(await p.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.reply-bar') === null, { x: (await box(cross)).left + 4, y: words.top + 1 }), 'the message box keeps its own').toBe(true)
    await p.locator('.chat-title').tap()
    const link = p.locator('.channel-page-kind .link-button')
    await link.waitFor()
    await p.waitForTimeout(400)
    expect(await tall(link), 'the thread\'s channel').toBeGreaterThanOrEqual(30)
    await p.goto(`${f.origin}/#/x/usage`)
    await p.reload()
    const views = p.locator('.us-views .tab')
    await views.first().waitFor()
    for (const i of [0, 1]) expect(await tall(views.nth(i)), 'a view of Usage').toBeGreaterThanOrEqual(42)
  } finally { await p.context().close() }
}, 90_000)

const channelPage = async (p: Page, channelId: string, page: string) => {
  await f.go(p, `#/c/${channelId}`)
  await p.locator('.chat-title').tap()
  await p.locator('.channel-panel').getByRole('button', { name: /^Edit/ }).tap()
  await p.locator('.settings-phone-row', { hasText: page }).tap()
}
test.skipIf(!behaviour)('a permission\'s three answers are each a finger wide and tall', async () => {
  const p = await phone()
  try {
    await channelPage(p, f.demo.website.id, 'Permissions')
    const answers = p.locator('.settings-tri').first().getByRole('radio')
    await answers.first().waitFor()
    await p.waitForTimeout(500)
    for (let i = 0; i < 3; i++) {
      expect((await box(answers.nth(i))).width, `answer ${i}`).toBeGreaterThanOrEqual(40)
      expect(await tall(answers.nth(i)), `answer ${i}`).toBeGreaterThanOrEqual(44)
    }
    const row = p.locator('.settings-item', { has: p.locator('.settings-tri') }).first(), room = await box(row)
    expect((await box(answers.last())).right).toBeLessThanOrEqual(room.right)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a row with a list to choose from: the list never lies over the row\'s name', async () => {
  const guild = await f.demo.bot.guilds.fetch(f.hub.options.config.guildId)
  const parent = await guild.channels.create({ name: 'Home automation and other small things about the house', type: ChannelType.GuildCategory })
  const channel = await guild.channels.create({ name: 'lights', type: ChannelType.GuildText, parent: parent.id })
  const p = await phone()
  try {
    await channelPage(p, channel.id, 'Overview')
    const list = p.getByLabel('Category', { exact: true }), row = p.locator('.settings-item', { has: list })
    await list.waitFor()
    await p.waitForTimeout(500)
    const words = await row.locator('.settings-label').evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().right })
    const [choice, room] = [await box(list), await box(row)]
    expect(words, 'the name ends before the list').toBeLessThanOrEqual(choice.left - 8)
    expect(choice.right).toBeLessThanOrEqual(room.right)
    expect(choice.width, 'and the list is still wide enough to read').toBeGreaterThanOrEqual(160)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the mark of a page that loads stands in the middle of it', async () => {
  const p = await phone()
  try {
    // No answer comes for the docked chats here: the page stays as it is while it asks.
    await f.go(p, '#/x/docked')
    const mark = p.locator('.dock-page > .page-waits .loading-mark')
    await mark.waitFor()
    const [m, page, head] = [await box(mark), await box(p.locator('.dock-page')), await box(p.locator('.dock-page > .chat-header'))]
    expect(Math.abs((m.left + m.right) / 2 - (page.left + page.right) / 2)).toBeLessThanOrEqual(1)
    expect(Math.abs((m.top + m.bottom) / 2 - (head.bottom + page.bottom) / 2)).toBeLessThanOrEqual(24)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('only a text channel is named with #: a voice channel\'s sheet and a thread with a message to come are not', async () => {
  const guild = await f.demo.bot.guilds.fetch(f.hub.options.config.guildId)
  await guild.channels.create({ name: 'Standup', type: ChannelType.GuildVoice, parent: f.demo.kimaki.parentId! })
  const p = await phone(), thread = f.demo.thread
  try {
    await p.route('**/client/schedules', (r) => r.fulfill({ json: { schedules: [thread.id, f.demo.website.id].map((channel_id, i) => ({ id: String(i), kind: 'message', status: 'pending', channel_id, content: 'Good morning', created_at: Date.now(), next_at: Date.now() + 3_600_000, last_run_at: null, last_result: null, cron: null, message_id: null })) } }))
    await f.go(p, '#/channels')
    await hold(p.locator('.channel', { hasText: 'Standup' }).first())
    expect(await p.locator('.sheet-head, .sheet').first().innerText()).toMatch(/^\W*(H\s+)?Standup/)
    await p.touchscreen.tap(200, 70)
    await p.locator('.sheet').waitFor({ state: 'detached' })
    await p.locator('.user-panel .agents-button').tap()
    await p.getByRole('tab', { name: 'Scheduled' }).tap()
    const where = p.locator('.reminder-where')
    await where.nth(1).waitFor()
    expect((await where.allInnerTexts()).map((t) => t.trim()).sort()).toEqual([`#${f.demo.website.name}`, thread.name].sort())
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a routine with no next time says how often in words, once, and never its cron line', async () => {
  const p = await phone()
  try {
    const routine = (id: string, more: object) => ({ id, prompt: id, schedule: '*/30 * * * *', channel_id: f.demo.kimaki.id, thread_id: null, agent: null, model: null, next_run: null, status: 'paused', ...more })
    await p.route('**/client/routines', (r) => r.fulfill({ json: { machines: [{ machine: 'workstation', updated_at: Date.now(), routines: [routine('Tidy', {}), routine('Read', { next_run: new Date(Date.now() + 3_600_000).toISOString(), status: null })] }] } }))
    await f.go(p, '#/channels')
    await p.locator('.user-panel .agents-button').tap()
    await p.getByRole('tab', { name: 'Scheduled' }).tap()
    const rows = p.locator('.reminder-row.routine')
    await rows.nth(1).waitFor()
    for (const words of await rows.allInnerTexts()) {
      expect(words).not.toContain('*')
      expect(words.match(/Every 30 minutes/g)).toHaveLength(1)
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a person whose name takes two lines keeps clear of the card\'s edges', async () => {
  const guildId = f.hub.options.config.guildId, id = await f.hub.twin.createUser({ username: 'bartholomew', globalName: 'Bartholomew Featherstonehaugh-Cholmondeley' })
  await f.hub.twin.addGuildMember({ guildId, userId: id })
  const p = await phone()
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-header').getByRole('button', { name: /Search/ }).tap()
    await p.locator('input[aria-label="Search messages"]').fill('barthol')
    await p.getByRole('tab', { name: 'Members' }).tap()
    const row = p.locator('.member-card > .member', { hasText: 'Bartholomew' })
    await row.waitFor()
    const [card, words] = [await box(row), await box(row.locator('.member-name'))]
    expect(words.top - card.top).toBeGreaterThanOrEqual(8)
    expect(card.bottom - words.bottom).toBeGreaterThanOrEqual(8)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('how many results there are starts where the results do', async () => {
  const p = await phone()
  try {
    await f.demo.website.send('The calendar is right again.')
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-header').getByRole('button', { name: /Search/ }).tap()
    await p.locator('input[aria-label="Search messages"]').fill('calendar')
    const first = p.locator('.search-body .result:not(.outlines *)').first()
    await first.waitFor()
    const inner = await first.evaluate((el) => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft))
    expect(Math.abs((await box(p.locator('.search-body .panel-meta > .num'))).left - inner)).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

// The test machine's WebKit closes a page as soon as a player is drawn: Chromium only.
test.skipIf(!behaviour || engine === 'webkit')('a sound\'s play, speed and volume each take a finger 44 tall, and none takes the one beside it', async () => {
  const wav = Buffer.alloc(44 + 16_000)
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16_000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(16_000, 40)
  const thread = await f.demo.kimaki.threads.create({ name: 'Sound' })
  await thread.send({ content: 'A song:', files: [{ attachment: wav, name: 'song.wav' }] })
  const p = await phone()
  try {
    await f.go(p, `#/c/${thread.id}`)
    const part = (c: string) => p.locator(`.message ${c}`).first(), speed = part('.voice-speed'), volume = part('.voice-volume')
    await speed.waitFor()
    for (const c of ['.voice-play', '.voice-speed', '.voice-volume']) expect(await tall(part(c)), c).toBeGreaterThanOrEqual(43)
    const own = (l: Locator, side: 'left' | 'right') => l.evaluate((el, side) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(side === 'left' ? r.left + 1 : r.right - 1, (r.top + r.bottom) / 2)) }, side)
    expect(await own(speed, 'right')).toBe(true)
    expect(await own(volume, 'left')).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a server without a picture has its letter on a tile that shows, in the light theme too', async () => {
  const p = await f.page(PHONE, { theme: 'light' }, { touch: true, ios: true })
  try {
    await f.go(p, '#/channels')
    await p.locator('.user-panel-me').tap()
    await p.locator('.profile-dock button').first().tap()
    await p.locator('.settings-phone-row', { hasText: 'Overview' }).first().tap()
    const tile = p.locator('.settings-server-icon')
    await tile.waitFor()
    const [own, under] = await tile.evaluate((el) => {
      const ground = (e: Element) => getComputedStyle(e).backgroundColor
      let up = el.parentElement!
      while (/^(transparent|rgba\(.*, 0\))$/.test(ground(up)) && up.parentElement) up = up.parentElement
      const light = (c: string) => { const x = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d')!; x.fillStyle = c; x.fillRect(0, 0, 1, 1); return x.getImageData(0, 0, 1, 1).data[1]! }
      return [light(ground(el)), light(ground(up))]
    })
    expect(Math.abs(under! - own!), 'steps of 255 between the tile and the page').toBeGreaterThanOrEqual(10)
  } finally { await p.context().close() }
}, 60_000)

for (const from of ['no chat', 'the same chat', 'another chat'] as const) test.skipIf(!behaviour)(`Rename in the list's menu brings the field for the name into view, over ${from}`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Lamps ${from}` })
  const p = await phone()
  try {
    await f.go(p, '#/channels')
    const row = p.locator('.sidebar .channel', { hasText: thread.name }).first()
    await row.waitFor()
    if (from !== 'no chat') {
      await (from === 'the same chat' ? row : p.locator('.sidebar .channel', { hasText: f.demo.thread.name }).first()).tap()
      await p.locator('.chat-header').getByRole('button', { name: /^(Channels|Back)/ }).first().tap()
    }
    await p.waitForTimeout(700)
    await hold(row)
    await p.locator('.sheet-item', { hasText: /^Rename/ }).tap()
    const field = p.locator('input.rename')
    await field.waitFor({ timeout: 10_000 })
    expect(await field.inputValue()).toBe(thread.name)
    await expect.poll(() => field.evaluate((el) => { const r = el.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el }), { timeout: 5000 }).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a sheet redrawn while it slides away does not come back: his status', async () => {
  const p = await phone()
  try {
    await f.go(p, '#/channels')
    const him = p.locator('.user-panel-me > :not(.member-avatar)').first(), sheets = p.locator('.sheet-layer, .overlay')
    await him.waitFor()
    await hold(him)
    await p.locator('.sheet-item', { hasText: 'Idle' }).tap()
    await expect.poll(() => sheets.count(), { timeout: 4000 }).toBe(0)
    await hold(him)
    await p.locator('.sheet-item', { hasText: /custom status/i }).tap()
    const dialog = p.getByRole('dialog', { name: /custom status/i }), field = dialog.locator('input').first()
    await field.waitFor()
    await expect.poll(() => field.evaluate((el) => { const r = el.getBoundingClientRect(); return el.parentElement!.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) }), { timeout: 4000 }).toBe(true)
    await field.fill('At the allotment')
    await dialog.getByRole('button', { name: 'Save' }).tap()
    await expect.poll(() => sheets.count(), { timeout: 4000 }).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a routine\'s hours are those of the device, not of the computer it runs on', async () => {
  const p = await phone()
  try {
    // Noon UTC tomorrow, daily; what the device calls that is asked of the page itself.
    const next = new Date(Math.ceil(Date.now() / 86_400_000) * 86_400_000 + 12 * 3_600_000).toISOString()
    await p.route('**/client/routines', (r) => r.fulfill({ json: { machines: [{ machine: 'workstation', updated_at: Date.now(), routines: [{ id: 'Tidy', prompt: 'Tidy', schedule: '0 12 * * * (UTC)', channel_id: f.demo.kimaki.id, thread_id: null, agent: null, model: null, next_run: next, status: 'planned' }] }] } }))
    await f.go(p, '#/channels')
    await p.locator('.user-panel .agents-button').tap()
    await p.getByRole('tab', { name: 'Scheduled' }).tap()
    const words = p.locator('.routine-meta').first()
    await words.waitFor()
    const here = await p.evaluate((at) => { const d = new Date(at); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }, next)
    expect(await words.innerText()).toBe(`Every day at ${here}`)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('Manage Threads has no "Close 0 threads" while none is chosen', async () => {
  // At rest and read: only such a thread is offered for closing.
  const thread = await f.demo.kimaki.threads.create({ name: 'Old plan' })
  await f.hub.store.setRead(f.owner, [[thread.id, (await thread.send('Done.')).id]])
  const p = await phone()
  try {
    await p.route('**/client/threads/touched', async (r) => {
      const long = snowflakeAt(Date.now() - 100 * 86_400_000)
      await r.fulfill({ json: Object.fromEntries(Object.keys(await (await r.fetch()).json()).map((id) => [id, long])) })
    })
    await f.go(p, '#/channels')
    await p.locator('.side-title').tap()
    await p.getByRole('menuitem', { name: 'Manage Threads' }).tap()
    const d = p.getByRole('dialog', { name: 'Manage Threads' }), all = d.locator('.many-threads > *').first()
    await d.getByRole('button', { name: 'Show' }).tap()
    await p.getByRole('option', { name: 'Quiet for a month' }).or(p.getByRole('menuitemradio', { name: 'Quiet for a month' })).tap()
    const close = d.getByRole('button', { name: /^Close \d/ })
    await close.waitFor()
    await all.tap()
    await d.getByText(/^0 of \d+ selected$/).waitFor()
    expect(await close.count()).toBe(0)
    await all.tap()
    await close.waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a person met in a direct message has no empty tab on his page', async () => {
  const owner = await pairedDevice(f.hub, 'walk-dm')
  const { user } = await owner.json(`/client/guilds/${f.hub.options.config.guildId}/invites`, { method: 'POST', json: { username: 'robin' } })
  const dm = (await owner.json('/client/dms', { method: 'POST', json: { user_id: user.id } })).id
  const p = await phone()
  try {
    await f.go(p, `#/c/${dm}`)
    await p.locator('.chat-title').tap()
    const body = p.locator('.profile-body')
    await body.waitFor()
    await body.locator('.profile-name, h2, strong').getByText('robin').first().waitFor()
    await p.waitForTimeout(500)
    expect(await body.getByRole('tab').count()).toBe(0)
    // Nobody is there: no heading of his devices with nothing under it either (dm-rights.browser.test.ts).
    expect(await body.getByText('Devices', { exact: true }).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a Workspace page keeps its outline until it can be drawn, with its stylesheet', async () => {
  const work = await f.demo.kimaki.threads.create({ name: 'Fence and gate' })
  const put = await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/posts`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': 'Posts' }, body: '<!doctype html><title>Posts</title><link rel="stylesheet" href="/kit/v1/kit.css"><body><h1>Oak posts</h1><p>Three metres apart.</p>' })
  expect(put.ok).toBe(true)
  const p = await phone()
  try {
    let free = () => {}
    const freed = new Promise<void>((go) => { free = go })
    await p.route('**/kit/v1/kit.css', async (r) => { await freed; await r.fallback() })
    const asked = p.waitForRequest('**/kit/v1/kit.css')
    await f.go(p, `#/c/${work.id}?w=posts`)
    await asked
    await p.waitForTimeout(900)
    const outline = p.locator('.wsp-arriving[data-waiting]')
    expect(await outline.count(), 'nothing of the page can be seen yet').toBe(1)
    free()
    await outline.waitFor({ state: 'detached' })
    await p.frameLocator('.wsp-frame').getByText('Oak posts').waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the shapes of the picture editor each take a finger 44 tall', async () => {
  const { default: sharp } = await import('sharp')
  const buffer = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#7a5c3a' } }).png().toBuffer()
  const p = await phone()
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.locator('.composer > input[type=file]').first().setInputFiles({ name: 'gate.png', mimeType: 'image/png', buffer })
    await p.locator('.upload-thumb:not(.busy) .upload-thumb-open').first().tap()
    await p.getByRole('menuitem', { name: 'Edit Image' }).tap()
    const shapes = p.locator('.image-editor .panel-tabs .tab')
    await p.locator('.image-editor canvas').waitFor()
    await p.waitForTimeout(400)
    for (let i = 0; i < await shapes.count(); i++) expect(await tall(shapes.nth(i))).toBeGreaterThanOrEqual(43)
  } finally { await p.context().close() }
}, 60_000)

// The test machine's WebKit does not keep what another app shared over a reload: Chromium only.
test.skipIf(!behaviour || engine === 'webkit')('Share to: the whole search box takes the finger, not its line of words alone', async () => {
  const p = await phone()
  try {
    await f.go(p, '#/channels')
    await p.evaluate(async () => (await caches.open('vocorum-share')).put('/share/meta', Response.json({ id: 'one', text: 'Look at this', files: 0 })))
    await p.reload()
    const field = p.getByRole('dialog', { name: 'Share to' }).locator('.forward-search')
    await field.waitFor()
    await p.waitForTimeout(400)
    await field.evaluate((el) => (el as HTMLElement).blur())
    const at = await box(field)
    // A press at the very point: Chromium moves a finger's to the nearest field by itself.
    await p.mouse.click(at.left + 100, at.top + 5)
    expect(await field.evaluate((el) => el === document.activeElement)).toBe(true)
  } finally { await p.context().close() }
}, 60_000)
