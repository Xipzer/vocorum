// Manage Threads (R050, R081): threads nobody has written in for a while are closed together, with an Undo
// that opens the same ones as old as they were; those whose run stopped go on with one press; one message goes
// to several and says for each whether it arrived. A bot's own status line does not make a thread look new.
import path from 'node:path'
import type { Interaction } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { behaviour, engine, shots, startFold } from './fold-kit.ts'
import { snowflakeAt } from './journeys-kit.ts'

const check = test.skipIf(!behaviour)
const DAY = 86_400_000
let f: Awaited<ReturnType<typeof startFold>>
const ids: Record<string, string> = {}

/** A thread made `days` ago, with a message from then and, for a later status line, one from `status` days ago. */
async function old(name: string, days: number, { status, parent = f.demo.kimaki.id, unread }: { status?: number; parent?: string; unread?: boolean } = {}) {
  const { prisma } = f.hub.twin
  const at = Date.now() - days * DAY
  const id = snowflakeAt(at)
  const lines = [{ content: 'Done, all tests pass.', at: at + 1000 }, ...(status === undefined ? [] : [{ content: '-# Switched model to Claude Opus 5.5 (high)', at: Date.now() - status * DAY }])]
  await prisma.channel.create({ data: { id, guildId: f.demo.kimaki.guild.id, type: 11, name, parentId: parent, ownerId: f.demo.bot.user!.id, createdAt: new Date(at) } })
  let last = ''
  for (const line of lines) {
    last = snowflakeAt(line.at)
    await prisma.message.create({ data: { id: last, channelId: id, authorId: f.demo.bot.user!.id, content: line.content, timestamp: new Date(line.at) } })
  }
  await prisma.channel.update({ where: { id }, data: { lastMessageId: last } })
  if (!unread) await f.hub.store.setRead(f.owner, [[id, last]])
  return (ids[name] = id)
}

const open = async () => new Set((await f.hub.twin.prisma.channel.findMany({ where: { archived: false, id: { in: Object.values(ids) } } })).map((c) => Object.keys(ids).find((n) => ids[n] === c.id)))
const dialog = (p: Page) => p.getByRole('dialog', { name: /Manage Threads|Message \d|Send|Sent|Continu/ })
const show = async (p: Page, label: string) => { await dialog(p).getByRole('button', { name: 'Show' }).click(); await p.getByRole('option', { name: label }).or(p.getByRole('menuitemradio', { name: label })).or(p.getByRole('radio', { name: label })).first().click() }
const listed = async (p: Page) => (await dialog(p).getByRole('group', { name: 'Threads' }).locator('.settings-radio-text:has(small) > span').allTextContents()).sort()
async function ask(p: Page, from: 'server' | 'channel' = 'server') {
  if (from === 'server') await p.locator('.side-head').first().click()
  else await p.locator(`.channel-list [data-nav="${f.demo.kimaki.id}"]`).click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Manage Threads' }).click()
  await dialog(p).getByRole('button', { name: 'Show' }).waitFor()
}
const still = async (p: Page, name: string) => { if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: path.join(shots, `manage-${engine}-${name}.png`), animations: 'disabled' }) }

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await old('Tidy the exports', 200)
  await old('Rename the services', 100, { status: 1 })
  await old('Plan for the voice room', 40)
  await old('Local eval', 10)
  await old('Yesterday', 1)
  await old('Site copy', 60, { parent: f.demo.website.id })
  await old('A favourite', 120)
  await old('Not read yet', 70, { unread: true })
  f.hub.access.invalidate()
}, 60_000)
afterAll(async () => f?.stop())
beforeEach(async () => {
  if (behaviour) await f.hub.twin.prisma.channel.updateMany({ where: { id: { in: Object.values(ids) } }, data: { archived: false, archiveTimestamp: null } })
})

check('he picks an age, leaves one out and closes the rest; Undo opens those again, as old as they were', async () => {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.evaluate((id) => fetch(`/client/favourites/${id}`, { method: 'PUT' }), ids['A favourite']!)
  await ask(p)
  const d = dialog(p)
  // A month at first. The status line of yesterday does not hide that nobody wrote for 100 days.
  await expect.poll(() => listed(p)).toEqual(['Plan for the voice room', 'Rename the services', 'Site copy', 'Tidy the exports'])
  await show(p, 'Quiet for three months')
  await expect.poll(() => listed(p)).toEqual(['Rename the services', 'Tidy the exports'])
  await show(p, 'Quiet for a week')
  await expect.poll(() => listed(p)).toEqual(['Local eval', 'Plan for the voice room', 'Rename the services', 'Site copy', 'Tidy the exports'])
  await show(p, 'Quiet for a month')
  await d.getByText('Site copy').click()
  await still(p, 'desktop')
  await d.getByRole('button', { name: 'Close 3 threads' }).click()
  await p.getByRole('status').getByText('3 threads closed').waitFor()
  expect(await open()).toEqual(new Set(['Local eval', 'Yesterday', 'Site copy', 'A favourite', 'Not read yet']))
  await still(p, 'closed')
  await p.getByRole('button', { name: 'Undo' }).click()
  await p.getByText('3 threads opened again').waitFor()
  expect((await open()).size).toBe(8)
  // Not brought to the top of his list by it.
  const row = await f.hub.twin.prisma.channel.findUnique({ where: { id: ids['Tidy the exports']! } })
  expect(row!.archiveTimestamp).toBe(null)
  await ask(p)
  await expect.poll(() => listed(p)).toEqual(['Plan for the voice room', 'Rename the services', 'Site copy', 'Tidy the exports'])
  await p.context().close()
}, 60_000)

check('from a channel it is about that channel; one the hub refuses is said, and Undo is for the others', async () => {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.route(`**/client/channels/${ids['Tidy the exports']}`, (r) => r.request().method() === 'PATCH' ? r.fulfill({ status: 403, json: { message: 'You cannot manage this thread' } }) : r.fallback())
  await ask(p, 'channel')
  expect(await listed(p)).not.toContain('Site copy')
  await dialog(p).getByRole('button', { name: /^Close \d threads$/ }).click()
  await p.getByRole('alert').getByText('1 thread not closed. You cannot manage this thread').waitFor()
  const left = await open()
  expect([left.has('Tidy the exports'), left.has('Site copy'), left.has('Rename the services')]).toEqual([true, true, false])
  await p.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(async () => (await open()).size).toBe(8)
  await p.context().close()
}, 60_000)

check('a phone: from the server\'s menu, and a read that failed can be tried again', async () => {
  const p = await f.page('phone')
  await f.go(p, '#/channels')
  let fail = true
  await p.route('**/client/threads/touched', (r) => fail ? r.fulfill({ status: 500, json: { message: 'No.' } }) : r.fallback())
  await p.locator('.side-title').tap()
  await p.getByRole('menuitem', { name: 'Manage Threads' }).tap()
  const d = dialog(p)
  await d.getByRole('alert').waitFor()
  fail = false
  await d.getByRole('button', { name: 'Retry' }).tap()
  await d.getByText('Tidy the exports').waitFor()
  await still(p, 'phone')
  await p.context().close()
}, 60_000)

check('an answer in a closed thread opens it again; a line about the model, or old history, does not', async () => {
  const id = ids['Local eval']!
  const close = () => f.hub.twin.simulateThreadArchive({ channelId: id, archived: true })
  const say = (content: string) => f.demo.bot.rest.post(`/channels/${id}/messages`, { body: { content } })
  const isOpen = async () => (await open()).has('Local eval')
  await close()
  await say('-# Switched model to Claude Opus 5.6 (high)')
  await f.hub.twin.mirrorMessage({ id: snowflakeAt(Date.now() - 5 * DAY), channelId: id, authorId: f.demo.bot.user!.id, content: 'Brought in later', timestamp: new Date(Date.now() - 5 * DAY) })
  await new Promise((r) => setTimeout(r, 400))
  expect(await isOpen()).toBe(false)
  await say('The eval is finished.')
  await expect.poll(isOpen).toBe(true)
  await f.hub.twin.simulateThreadLock({ channelId: id, locked: true })
  await close()
  await say('Said in a locked one.')
  await new Promise((r) => setTimeout(r, 400))
  expect(await isOpen()).toBe(false)
  await f.hub.twin.simulateThreadLock({ channelId: id, locked: false })
}, 60_000)

check('Continue goes on with every thread that stopped; a message says for each whether it arrived, and goes once', async () => {
  const say = (id: string, content: string) => f.demo.bot.rest.post(`/channels/${id}/messages`, { body: { content } })
  const [a, b] = [ids['Local eval']!, ids['Site copy']!]
  for (const id of [a, b]) await say(id, 'Error: the model did not answer')
  const p = await f.page('desktop')
  const posts: string[] = []
  p.on('request', (q) => { if (q.method() === 'POST' && q.url().endsWith('/messages')) posts.push(q.url().split('/').at(-2)!) })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await ask(p)
  const d = dialog(p)
  // Those that stopped come first.
  await expect.poll(() => listed(p)).toEqual(['Local eval', 'Site copy'])
  await still(p, 'stopped')
  await d.getByRole('button', { name: 'Continue 2 threads' }).click()
  await p.getByRole('dialog', { name: 'Continued 2 of 2 threads' }).waitFor()
  await still(p, 'continued')
  await d.getByRole('button', { name: 'Done' }).click()
  const said = (id: string) => f.hub.twin.prisma.message.findMany({ where: { channelId: id, authorId: f.owner }, orderBy: { id: 'asc' } }).then((all) => all.map((m) => m.content))
  expect([await said(a), await said(b)]).toEqual([['Continue'], ['Continue']])
  // One message to all but one, one of them refused.
  await p.route(`**/client/channels/${b}/messages`, (r) => r.request().method() === 'POST' ? r.fulfill({ status: 403, json: { message: 'You cannot write there' } }) : r.fallback())
  await ask(p)
  await show(p, 'All open threads')
  for (const name of ['Local eval', 'Site copy', 'Tidy the exports']) await d.getByText(name, { exact: true }).click()
  await d.getByRole('button', { name: 'Message…' }).click()
  await d.getByRole('textbox', { name: 'Message' }).fill('Where are we?')
  await still(p, 'message')
  await d.getByRole('button', { name: 'Send to 3 threads' }).click()
  await p.getByRole('dialog', { name: 'Sent to 2 of 3 threads' }).waitFor()
  await p.getByText('Not sent. You cannot write there').waitFor()
  await still(p, 'sent')
  expect([(await said(a)).at(-1), (await said(ids['Tidy the exports']!)).at(-1), await said(b)]).toEqual(['Where are we?', 'Where are we?', ['Continue']])
  expect(posts.filter((id) => id === a)).toHaveLength(2)
  await p.context().close()
}, 90_000)

check('a stopped run goes on by its own Resume, one after the other; an expired one by a message; a login is left to him', async () => {
  const post = (id: string, cause: string) => f.demo.bot.rest.post(`/channels/${id}/messages`, { body: { content: '-# ✗ ECONNREFUSED: Unable to connect.', components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Resume', custom_id: `run-resume:${cause}` }] }] } })
  const names = ['Local eval', 'Tidy the exports', 'Yesterday', 'Site copy', 'Rename the services'], [first, second, expired, login, newer] = names.map((n) => ids[n]!)
  await post(first!, 'a1:network'); await post(second!, 'a2:network'); await post(expired!, 'old:network'); await post(login!, 'a4:login'); await post(newer!, 'new:network')
  const pressed: Array<{ id: string; at: number }> = []
  const onPress = (i: Interaction) => {
    if (!i.isButton() || !i.customId.startsWith('run-resume:')) return
    pressed.push({ id: i.customId, at: Date.now() })
    // As the bot does: taken, or its line written anew when the button is from before it was restarted.
    const line = i.customId.includes(':old:') ? 'This Resume button has expired' : i.customId.includes(':new:') ? 'A newer run started' : null
    void (line ? i.update({ content: `-# ✗ ECONNREFUSED: Unable to connect.\n-# ${line}`, components: [] }) : i.deferUpdate()).catch(() => {})
  }
  // The demo's bot answers every button by itself: here this one does.
  const demo = f.demo.bot.listeners('interactionCreate')
  f.demo.bot.removeAllListeners('interactionCreate').on('interactionCreate', onPress)
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await ask(p)
    const d = dialog(p)
    await show(p, 'Stopped on an error')
    await expect.poll(() => listed(p)).toEqual([...names].sort())
    await d.getByRole('button', { name: 'Continue 5 threads' }).click()
    await p.getByRole('dialog', { name: 'Continued 4 of 5 threads' }).waitFor()
    await d.getByText("Not continued. The model's login expired. Log in again, then Resume here.").waitFor()
    await still(p, 'resumed')
    expect(pressed.map((x) => x.id).sort()).toEqual(['run-resume:a1:network', 'run-resume:a2:network', 'run-resume:new:network', 'run-resume:old:network'])
    for (let i = 1; i < pressed.length; i++) expect(pressed[i]!.at - pressed[i - 1]!.at).toBeGreaterThan(500)
    const said = (id: string) => f.hub.twin.prisma.message.findMany({ where: { channelId: id, authorId: f.owner }, orderBy: { id: 'asc' } }).then((all) => all.map((m) => m.content).at(-1))
    expect(await said(expired!)).toBe('Continue')
    // Taken, or going already from another window: nothing is posted.
    expect(await said(second!)).not.toBe('Continue')
    expect(await said(newer!)).not.toBe('Continue')
  } finally { f.demo.bot.off('interactionCreate', onPress); for (const l of demo) f.demo.bot.on('interactionCreate', l as () => void); await p.context().close() }
}, 90_000)
