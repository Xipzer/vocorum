// A server brought over from Discord, with no computer of this hub in it: a chat that was an agent's says over its message box
// that nobody answers there, and how to get one. Nothing of it where people talk among themselves, nor where the
// agent's computer is only away.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { Hub } from '../src/hub.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { memberDevice, pairedDevice, type TestDevice } from './helpers.ts'

let f: Fold, hub: Hub, owner: TestDevice, room = '', bot = ''
const at: Record<string, string> = {}

const make = async (name: string, type: number, parentId: string | null = null) => {
  const id = String(BigInt(Date.now()) * 4194304n + BigInt(Math.floor(Math.random() * 4e6)))
  await hub.twin.prisma.channel.create({ data: { id, guildId: room, name, type, parentId } })
  return (at[name] = id)
}
const says = (channelId: string, content: string, userId = f.owner) => hub.twin.simulateUserMessage({ channelId, userId, content })

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold(); hub = f.hub
  owner = await pairedDevice(hub)
  room = (await hub.store.addGuild('Garden Room')).id
  // The Talk bot is in every server, and answers no message.
  await hub.store.addBot('talk'); await hub.store.setBotGuilds('talk', [f.demo.kimaki.guildId, room])
  await hub.reload()
  bot = String(BigInt(Date.now()) * 4194304n)
  await hub.twin.prisma.user.create({ data: { id: bot, username: 'garden-bot', bot: true, discriminator: '0' } })
  const kimaki = await make('Kimaki Garden', 4), people = await make('Text Channels', 4)
  await make('plants', 0, kimaki); await make('seeds', 11, at['plants']!)
  await make('lounge', 0, people); await make('picnic', 11, at['lounge']!); await make('old-run', 11, at['lounge']!); await make('last-year', 11, at['plants']!)
  hub.access.invalidate()
  await says(at['seeds']!, 'Which seeds first?'); await says(at['lounge']!, 'Hello all'); await says(at['picnic']!, 'Bring a blanket')
  // A bot that is no agent, and an agent's run outside its own category.
  await says(at['picnic']!, 'Rain at four', bot)
  await says(at['old-run']!, 'Sort the shed'); await says(at['old-run']!, '-# ┣ shell _Sort the shed_', bot); await says(at['old-run']!, 'Sorted.\n-# *main ⋅ 2m 30s ⋅ 31% ⋅ some-model*', bot)
  // Its last word is a person's, and a month old.
  const old = await says(at['last-year']!, 'And the roses?')
  await hub.twin.prisma.message.update({ where: { id: old.id }, data: { timestamp: new Date(Date.now() - 30 * 86_400_000) } })
}, 120_000)
afterAll(async () => { await f?.stop() })

const line = (p: Page) => p.locator('.status-line', { hasText: 'No agent answers here yet' })
const shown = async (p: Page, id: string) => {
  await f.go(p, `#/c/${id}`)
  await p.locator('.app > .chat .message').last().waitFor()
  await p.waitForTimeout(700)
  return line(p).count()
}

test.skipIf(!behaviour)('the hub says which servers no computer is in, the Talk bot aside', async () => {
  expect((await owner.json('/client/state')).unattended_guilds).toEqual([room])
  await hub.store.addBot('garden-mac'); await hub.store.setBotGuilds('garden-mac', [room]); await hub.reload()
  // It is not connected: away, and at home there all the same.
  expect((await owner.json('/client/state')).unattended_guilds).toEqual([])
  await hub.store.revokeBot('garden-mac'); await hub.reload()
  expect((await owner.json('/client/state')).unattended_guilds).toEqual([room])
})

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: an agent's chat nobody answers in says so, one of people does not`, async () => {
  const p = await f.page(size)
  try {
    expect(await shown(p, at['seeds']!)).toBe(1)
    // Nothing is waited for: the agent had the last word, or it is long ago. It comes with the first letter typed, and goes with the last.
    for (const name of ['old-run', 'last-year']) {
      expect([name, await shown(p, at[name]!)]).toEqual([name, 0])
      const box = p.locator('.composer textarea'), top = () => box.evaluate((el) => Math.round(el.getBoundingClientRect().top)), before = await top()
      await box.fill('A')
      await line(p).waitFor()
      expect([name, await top()]).toEqual([name, before])
      await box.fill('')
      await line(p).waitFor({ state: 'detached' })
    }
    for (const name of ['lounge', 'picnic']) expect([name, await shown(p, at[name]!)]).toEqual([name, 0])
    expect(['of an agent that is there', await shown(p, f.demo.thread.id)]).toEqual(['of an agent that is there', 0])
    // It stays as a message is written: nothing under that says it once more.
    await shown(p, at['seeds']!)
    const top = () => line(p).evaluate((el) => Math.round(el.getBoundingClientRect().top)), before = await top()
    await p.locator('.composer textarea').fill('Anybody?'); await p.locator('.composer textarea').press('Enter')
    await p.locator('.message', { hasText: 'Anybody?' }).last().waitFor(); await p.waitForTimeout(500)
    if (size === 'desktop') expect(await top()).toBe(before)
    expect([await line(p).count(), await p.locator('.nobody-answers').count()]).toEqual([1, 0])
    if (process.env['NOBODY_SHOTS']) await p.screenshot({ path: `${process.env['NOBODY_SHOTS']}/${size}.png` })
    await line(p).getByRole('button', { name: 'Connect one' }).click()
    await p.locator('.settings-layer', { hasText: 'Setup and health' }).first().waitFor()
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('it goes by itself once a computer is in the server', async () => {
  const p = await f.page('desktop')
  try {
    expect(await shown(p, at['seeds']!)).toBe(1)
    await hub.store.addBot('garden-pc'); await hub.store.setBotGuilds('garden-pc', [room]); await hub.reload()
    await expect.poll(() => line(p).count(), { timeout: 15_000 }).toBe(0)
  } finally { await hub.store.revokeBot('garden-pc'); await hub.reload(); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('somebody who cannot connect one is not offered it', async () => {
  const { device, userId } = await memberDevice(hub, 'sam')
  await hub.twin.addGuildMember({ guildId: room, userId })
  hub.access.invalidate()
  expect((await device.json('/client/state')).unattended_guilds).toContain(room)
  const p = await f.page('desktop')
  try {
    await p.route('**/client/state*', async (r) => { const answer = await r.fetch(); await r.fulfill({ response: answer, json: { ...(await answer.json()), hub_owner: false } }) })
    await shown(p, at['seeds']!)
    expect((await line(p).innerText()).trim()).toBe('No agent answers here yet')
  } finally { await p.context().close() }
}, 60_000)
