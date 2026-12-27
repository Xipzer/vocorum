// What he presses while the hub is away for a few seconds (a restart) waits for it and happens once, as he
// left it (hub-away.ts, api.ts repeated, attempted and sentOnce). A press whose answer was lost goes again, and
// the hub knows it (src/attempts.ts). A request that fails while the hub is there is said, and not made again.
// Both engines (FOLD_ENGINE=webkit).

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, Events, type AnyThreadChannel, type ForumChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
const pressed: string[] = []
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  f.demo.bot.on(Events.InteractionCreate, (i) => { if (i.isButton()) pressed.push(i.customId) })
}, 60_000)
afterAll(async () => { await f?.stop() })

async function open(chat: string) {
  const p = await f.page('desktop')
  const gap = await hubGap(f, p)
  await f.go(p, `#/c/${chat}`)
  await waitFor(() => gap.hellos() > 0)
  return { p, ...gap }
}
const channel = (where: object) => f.hub.twin.prisma.channel.count({ where })
const last = (p: Page) => p.locator('.message').last()
const menu = async (p: Page, item: string | RegExp) => {
  await last(p).click({ button: 'right' })
  await p.getByRole('menuitem', { name: item }).first().waitFor()
}
// How many the hub lists there, asked by the page itself.
const listed = (p: Page, path: string) => p.evaluate(async (path) => {
  const body = await (await fetch(path)).json()
  return (Array.isArray(body) ? body : Object.values(body).find(Array.isArray) as unknown[]).length
}, path)
const unreached = (p: Page) => p.getByText(/Can't reach the hub|not renamed\. Couldn’t connect/)

type Press = { name: string; at: () => string; ready: (p: Page) => Promise<unknown>; press: (p: Page) => Promise<unknown>; done: (p: Page) => Promise<number> }
let forum: ForumChannel
const PRESSES: Press[] = [
  { name: "an agent's button", at: () => f.demo.thread.id, ready: (p) => p.getByRole('button', { name: 'Other…' }).waitFor(),
    press: (p) => p.locator('.message .button:not([disabled])', { hasNotText: 'Other' }).first().click(), done: async () => pressed.length },
  { name: 'a new forum post', at: () => forum.id,
    ready: async (p) => { await p.getByRole('button', { name: /New post/i }).first().click(); await p.getByLabel('Post title').fill('Post in the gap'); await p.getByLabel('First message').fill('Do the work') },
    press: (p) => p.locator('.forum-new').getByRole('button', { name: 'Post', exact: true }).click(), done: () => channel({ name: 'Post in the gap' }) },
  { name: 'a new channel', at: () => f.demo.website.id,
    ready: async (p) => { await p.locator('.side-title').click(); await p.getByRole('menuitem', { name: /^Create Channel$/i }).click(); await p.getByPlaceholder('new-channel').fill('made-in-the-gap') },
    press: (p) => p.getByRole('dialog').getByRole('button', { name: 'Create Channel' }).click(), done: () => channel({ name: 'made-in-the-gap' }) },
  { name: 'a rename', at: () => f.demo.thread.id,
    ready: async (p) => { await p.locator('.chat-header').getByRole('button', { name: 'More' }).first().click(); await p.getByRole('menuitem', { name: 'Rename' }).click(); await p.locator('input.rename').fill('Named in the gap') },
    press: (p) => p.locator('input.rename').press('Enter'), done: () => channel({ name: 'Named in the gap' }) },
  { name: 'a bookmark', at: () => f.demo.website.id, ready: (p) => menu(p, /Bookmark/),
    press: (p) => p.getByRole('menuitem', { name: /Bookmark/ }).first().click(), done: (p) => listed(p, '/client/bookmarks') },
  { name: 'a reaction', at: () => f.demo.website.id,
    ready: async (p) => { await last(p).hover(); await last(p).getByRole('button', { name: /reaction/i }).first().click(); await p.locator('.emoji-picker .emoji-cell').first().waitFor() },
    press: (p) => p.locator('.emoji-picker .emoji-cell').first().click(), done: () => f.hub.twin.prisma.reaction.count({ where: { userId: f.owner } }) },
  { name: 'a reminder', at: () => f.demo.website.id,
    ready: async (p) => { await menu(p, /Remind/); await p.getByRole('menuitem', { name: /Remind/ }).first().click(); await p.getByRole('menuitem', { name: /hour|minutes/i }).first().waitFor() },
    press: (p) => p.getByRole('menuitem', { name: /hour|minutes/i }).first().click(), done: (p) => listed(p, '/client/schedules') },
]

test.skipIf(!behaviour)('a press in the gap waits for the hub and happens once', async () => {
  forum = (await f.demo.kimaki.guild.channels.create({ name: 'gap-forum', type: ChannelType.GuildForum })) as ForumChannel
  const got: Record<string, unknown> = {}
  for (const c of PRESSES) {
    const { p, away, back } = await open(c.at())
    try {
      const before = await c.done(p)
      await c.ready(p)
      await away()
      await c.press(p)
      await p.waitForTimeout(1500)
      const said = await unreached(p).count()
      await back()
      await waitFor(async () => (await c.done(p)) > before, { timeout: 6000 }).catch(() => {})
      await p.waitForTimeout(500)
      got[c.name] = { times: (await c.done(p)) - before, said }
    } catch (error) {
      got[c.name] = String(error).slice(0, 200)
    } finally {
      await p.context().close()
    }
  }
  expect(got).toEqual(Object.fromEntries(PRESSES.map((c) => [c.name, { times: 1, said: 0 }])))
}, 180_000)

const rename = async (p: Page, to: string) => {
  await p.locator('.chat-header').getByRole('button', { name: 'More' }).first().click()
  await p.getByRole('menuitem', { name: 'Rename' }).click()
  await p.locator('input.rename').fill(to)
  await p.locator('input.rename').press('Enter')
}

test.skipIf(!behaviour)('two presses on one thing in the gap end on his last', async () => {
  const { p, away, back } = await open(f.demo.thread.id)
  const sent: string[] = []
  p.on('requestfinished', (r) => { if (r.method() === 'PATCH') sent.push(JSON.parse(r.postData()!).name) })
  await away()
  await rename(p, 'First name')
  await rename(p, 'Last name')
  await back()
  await waitFor(() => sent.length >= 1)
  await p.waitForTimeout(500)
  // The first, not sent yet, gave way to it.
  expect(sent).toEqual(['Last name'])
  expect(await channel({ id: f.demo.thread.id, name: 'Last name' })).toBe(1)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('an answer lost as the hub leaves: what he did goes again and is done once', async () => {
  const got: Record<string, unknown> = {}
  for (const name of ['a bookmark', 'a new forum post', 'a new channel']) {
    const c = PRESSES.find((c) => c.name === name)!
    const { p, away, back } = await open(name === 'a bookmark' ? f.demo.thread.id : c.at())
    const before = await c.done(p)
    await c.ready(p)
    let tries = 0
    const path = { 'a bookmark': '**/client/bookmarks/**', 'a new forum post': '**/client/channels/*/threads', 'a new channel': '**/client/guilds/*/channels' }[name]!
    p.on('request', (r) => { if (r.method() !== 'GET' && /bookmarks\/|threads$|channels$/.test(r.url())) tries++ })
    await p.route(path, async (r) => {
      if (r.request().method() === 'GET') return r.fallback()
      await r.fetch()
      await away()
      await r.abort()
    }, { times: 1 })
    await c.press(p)
    await waitFor(() => tries > 0)
    await p.waitForTimeout(1500)
    await back()
    await p.waitForTimeout(1500)
    got[name] = { made: (await c.done(p)) - before, again: tries > 1, said: (await unreached(p).count()) > 0 }
    await p.context().close()
  }
  // How often it was asked for is the connection's affair: a hub on its way out can still answer something else.
  const once = { made: 1, again: true, said: false }
  expect(got).toEqual({ 'a bookmark': once, 'a new forum post': once, 'a new channel': once })
}, 60_000)

test.skipIf(!behaviour)('a request that fails while the hub is there goes once more, and is said when that fails too', async () => {
  const { p } = await open(f.demo.thread.id)
  let tries = 0
  await p.route(`**/client/channels/${f.demo.thread.id}`, (r) => (r.request().method() === 'PATCH' ? (tries++, r.abort()) : r.fallback()))
  await rename(p, 'Never said')
  await unreached(p).first().waitFor({ timeout: 6000 })
  await p.waitForTimeout(1500)
  expect(tries).toBe(2)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('the network drops for a moment and the socket never notices: what he did waits, and happens once', async () => {
  const { p, hellos } = await open(f.demo.thread.id)
  const before = hellos(), sent: string[] = []
  p.on('requestfinished', (r) => { if (r.method() === 'PATCH') sent.push(JSON.parse(r.postData()!).name) })
  const all = (url: URL) => url.origin === f.origin
  await p.route(all, (r) => r.abort())
  await rename(p, 'In a tunnel')
  await p.waitForTimeout(4000)
  expect([sent.length, await unreached(p).count()]).toEqual([0, 0])
  await p.unroute(all)
  await waitFor(() => sent.length > 0)
  await p.waitForTimeout(2500)
  expect([sent, hellos() - before, await channel({ id: f.demo.thread.id, name: 'In a tunnel' })]).toEqual([['In a tunnel'], 0, 1])
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)("the network drops and the button means something else when it is back: it is not pressed, and he is told", async () => {
  const thread = await f.demo.bot.channels.fetch(f.demo.thread.id)
  const row = (label: string) => [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId('dropped-id').setLabel(label).setStyle(ButtonStyle.Primary))]
  const message = await (thread as AnyThreadChannel).send({ content: 'Shall I go on without you?', components: row('Keep them all') })
  const { p } = await open(f.demo.thread.id)
  const before = pressed.length, all = (url: URL) => url.origin === f.origin
  await p.getByRole('button', { name: 'Keep them all' }).waitFor()
  await p.route(all, (r) => r.abort())
  await p.getByRole('button', { name: 'Keep them all' }).click()
  await p.locator('.message .send-waiting').waitFor({ timeout: 10_000 })
  await message.edit({ components: row('Delete them all') })
  await p.getByRole('button', { name: 'Delete them all' }).waitFor()
  await p.unroute(all)
  await p.getByRole('alert').filter({ hasText: 'Your answer was not sent. The message changed first.' }).waitFor({ timeout: 6000 })
  expect(pressed.length).toBe(before)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a phone that slept with a press waiting does not make it on waking', async () => {
  const p = await f.page('desktop')
  await p.clock.install()
  const { away, back, hellos } = await hubGap(f, p)
  const c = PRESSES[1]!
  await f.go(p, `#/c/${c.at()}`)
  await waitFor(() => hellos() > 0)
  const before = await c.done(p)
  await c.ready(p)
  await away()
  await c.press(p)
  await p.clock.setSystemTime(Date.now() + 3_600_000)
  await back()
  await p.waitForTimeout(1500)
  expect(await c.done(p)).toBe(before)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('no answer and pressed again: the same post, not a second', async () => {
  const c = PRESSES.find((c) => c.name === 'a new forum post')!
  const { p } = await open(c.at())
  const before = await c.done(p)
  await c.ready(p)
  await p.route('**/client/channels/*/threads', async (r) => {
    if (r.request().method() === 'GET') return r.fallback()
    await r.fetch()
    await r.abort()
  }, { times: 2 })
  await c.press(p)
  await unreached(p).first().waitFor({ timeout: 6000 })
  await c.press(p)
  await p.locator('.forum-new').waitFor({ state: 'detached' })
  expect((await c.done(p)) - before).toBe(1)
  await p.context().close()
}, 60_000)

const shot = (p: Page, name: string) => process.env['HUB_SCREENSHOTS'] ? p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/waiting-${engine}-${name}.png`, animations: 'disabled' }) : undefined

test.skipIf(!behaviour)("an agent's button says it waits, and is not pressed when he calls it off, or leaves", async () => {
  const thread = await f.demo.bot.channels.fetch(f.demo.thread.id)
  await (thread as AnyThreadChannel).send({ content: 'Shall I start?', components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId('waits').setLabel('Start the work').setStyle(ButtonStyle.Primary))] })
  const { p, away, back } = await open(f.demo.thread.id)
  const before = pressed.length
  const line = p.locator('.message .send-waiting', { hasText: 'Waiting for the hub' })
  const button = p.getByRole('button', { name: 'Start the work' })
  await button.waitFor()
  await away()
  await button.click()
  await line.waitFor({ timeout: 3000 })
  await p.waitForTimeout(3000)
  // Said on the thing he pressed, so the connection's pill does not count it too.
  expect(await p.locator('.offline-notice').innerText()).not.toMatch(/waiting/)
  await shot(p, 'button')
  await line.getByRole('button', { name: 'Cancel' }).click()
  await line.waitFor({ state: 'detached' })
  expect(await p.locator('.snackbar').count()).toBe(0)
  await button.click()
  await line.waitFor({ timeout: 3000 })
  await p.evaluate((hash) => { location.hash = hash }, `#/c/${f.demo.website.id}`)
  await p.getByRole('alert').filter({ hasText: 'Your answer was not sent. You left before the hub was back.' }).waitFor({ timeout: 3000 })
  await back()
  await p.waitForTimeout(1500)
  expect(pressed.length).toBe(before)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('what shows nothing itself is counted on the pill, and can be called off there', async () => {
  const c = PRESSES.find((c) => c.name === 'a bookmark')!
  const { p, away, back } = await open(c.at())
  const before = await c.done(p)
  await c.ready(p)
  await away()
  await c.press(p)
  const pill = p.locator('.offline-notice', { hasText: '1 action waiting' })
  await pill.waitFor({ timeout: 3000 })
  await shot(p, 'pill')
  await pill.getByRole('button', { name: 'Cancel' }).click()
  await p.waitForFunction(() => !document.querySelector('.offline-notice')?.textContent?.includes('waiting'))
  expect(await p.locator('.snackbar').count()).toBe(0)
  await back()
  await p.waitForTimeout(1500)
  expect(await c.done(p)).toBe(before)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a rename that waited does not write over a name given meanwhile, and says so', async () => {
  const { p, away, back } = await open(f.demo.thread.id)
  await away()
  await rename(p, 'Mine, late')
  await f.hub.twin.simulateThreadRename({ channelId: f.demo.thread.id, userId: f.owner, name: 'Named elsewhere' })
  await back()
  await p.getByRole('alert').filter({ hasText: 'renamed to “Named elsewhere” meanwhile' }).waitFor({ timeout: 6000 })
  expect(await channel({ id: f.demo.thread.id, name: 'Named elsewhere' })).toBe(1)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)("an agent's button that means something else when the hub is back is not pressed", async () => {
  const thread = await f.demo.bot.channels.fetch(f.demo.thread.id)
  const row = (label: string) => [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId('same-id').setLabel(label).setStyle(ButtonStyle.Primary))]
  const message = await (thread as AnyThreadChannel).send({ content: 'Shall I go on?', components: row('Keep the files') })
  const { p, away, back } = await open(f.demo.thread.id)
  const before = pressed.length
  const button = p.getByRole('button', { name: 'Keep the files' })
  await button.waitFor()
  await away()
  await button.click()
  await message.edit({ components: row('Delete the files') })
  await back()
  await p.getByRole('alert').filter({ hasText: 'Your answer was not sent. The message changed first.' }).waitFor({ timeout: 6000 })
  expect(pressed.length).toBe(before)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a channel called off while it waits for the hub is not made when the hub is back', async () => {
  const c = PRESSES.find((c) => c.name === 'a new channel')!
  const { p, away, back } = await open(c.at())
  const before = await channel({})
  await c.ready(p)
  await away()
  await c.press(p)
  await p.getByRole('button', { name: 'Waiting for the hub' }).waitFor({ timeout: 4000 })
  await p.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await p.getByRole('dialog').waitFor({ state: 'detached' })
  await back()
  await p.waitForTimeout(1500)
  expect(await channel({})).toBe(before)
  await p.context().close()
}, 60_000)
