// A chat opened for the first time while the hub is away (R154): its outlines stand there, and its messages
// come by themselves once the hub is back. Nothing failed, so nothing says so: the notice at the top says why it waits. So does the older page a chat could not get.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ChannelType, type TextChannel } from 'discord.js'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'
import { waitFor } from './helpers.ts'

let f: Fold, unread: TextChannel, long: TextChannel
beforeAll(async () => {
  if (!ready || !behaviour) return
  f = await startFold()
  const make = async (name: string) => (await f.demo.website.guild.channels.create({ name, type: ChannelType.GuildText })) as TextChannel
  unread = await make('never-opened')
  await unread.send('Here it is.')
  long = await make('long-one')
  for (let i = 1; i <= 60; i++) {
    const m = await long.send(`Line ${i}`)
    if (i === 1) await m.startThread({ name: 'From the first line' })
  }
}, 120_000)
afterAll(async () => { await f?.stop() })

const SIZES = { desktop: ['desktop', {}], phone: ['phone', { ios: true }], ipad: [{ width: 1180, height: 820 }, { ios: true, touch: true }] } as const
for (const [name, [size, options]] of Object.entries(SIZES)) test.skipIf(!behaviour)(`${name}: a chat never read keeps its outlines while the hub is away, and comes by itself when it is back`, async () => {
  const p = await f.page(size, {}, options)
  const gap = await hubGap(f, p, 'ios' in options)
  await f.go(p, `#/c/${f.demo.website.id}`)
  await waitFor(() => gap.hellos() > 0)
  await gap.away()
  await p.evaluate((id) => { location.hash = `#/c/${id}` }, unread.id)
  const note = p.locator('.chat').getByRole('alert').filter({ hasText: "Couldn't load the messages." }), outlines = p.locator('.chat:not([data-covered]) .history-skeleton')
  await outlines.waitFor()
  await p.locator('.offline-notice').waitFor()
  await p.waitForTimeout(1500)
  expect([await outlines.count(), await note.count()], 'its outlines, its errors').toEqual([1, 0])
  if (process.env['LOOK']) await p.screenshot({ path: `${process.env['LOOK']}/${name}-never-read.png` })
  await gap.back()
  await p.locator('.chat').getByText('Here it is.').waitFor()
  expect([await outlines.count(), await note.count()]).toEqual([0, 0])
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('an older page that could not be read comes by itself when the hub is back', async () => {
  const p = await f.page('desktop')
  const gap = await hubGap(f, p)
  let cut = true
  await p.route((u) => u.pathname === `/client/channels/${long.id}/messages` && u.searchParams.has('before'), (r) => (cut ? r.abort() : r.fallback()))
  await f.go(p, `#/c/${long.id}`)
  const line = p.getByText("Couldn't load earlier messages.")
  await line.first().waitFor()
  await gap.away()
  cut = false
  await gap.back()
  await p.locator('.chat').getByText('Line 1', { exact: true }).waitFor({ state: 'attached' })
  expect(await line.count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)("a thread's first message that could not be read stands in the list once the hub is back", async () => {
  const p = await f.page('desktop')
  const gap = await hubGap(f, p)
  let cut = true
  // Nor by the chat beside the list, which reads on to its first message.
  await p.route((u) => u.pathname === `/client/channels/${long.id}/messages` && u.searchParams.has('before'), (r) => (cut ? r.abort() : r.fallback()))
  await f.go(p, `#/c/${long.id}`)
  await p.locator('.chat-header').getByRole('button', { name: 'Threads', exact: true }).click()
  const row = p.locator('.panel-thread').filter({ hasText: 'From the first line' })
  await row.waitFor()
  await expect.poll(() => row.locator('.outlines').count()).toBe(0)
  expect(await row.getByText('Line 1', { exact: true }).count()).toBe(0)
  await gap.away()
  cut = false
  await gap.back()
  await row.getByText('Line 1', { exact: true }).waitFor()
  await p.context().close()
}, 60_000)
