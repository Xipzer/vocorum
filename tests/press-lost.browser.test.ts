// A press whose answer was lost (a train, a restart): the bot has it, so nothing on screen may say it was not sent.

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Events, type AnyThreadChannel, type Message } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
const pressed: string[] = []
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  // The one who answers here: with the demo bot answering the same press, whichever came second failed.
  f.demo.bot.removeAllListeners(Events.InteractionCreate)
  f.demo.bot.on(Events.InteractionCreate, (i) => {
    if (!i.isButton()) return
    pressed.push(i.customId)
    void i.deferUpdate().catch(() => {})
  })
}, 60_000)
afterAll(async () => { await f?.stop() })

const row = (id: string, off = false) => [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(id).setLabel(id).setStyle(ButtonStyle.Primary).setDisabled(off))]
// `done`: what the bot does to its message before the answer is lost.
async function lost(id: string, done?: (message: Message, p: Page) => Promise<unknown>) {
  const thread = await f.demo.bot.channels.fetch(f.demo.thread.id)
  const message: Message = await (thread as AnyThreadChannel).send({ content: `Shall I? ${id}`, components: row(id) })
  const p = await f.page('desktop')
  const gap = await hubGap(f, p)
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await waitFor(() => gap.hellos() > 0)
  let gone = false
  await p.route('**/client/interactions', async (r) => {
    await r.fetch()
    await done?.(message, p)
    await gap.away()
    await r.abort()
    gone = true
  }, { times: 1 })
  await p.getByRole('button', { name: id, exact: true }).click()
  await waitFor(() => gone && pressed.includes(id))
  return { p, ...gap }
}
// Not the place where a call would ring, which is always there.
const said = async (p: Page) => (await p.locator('[role=alert], .snackbar').allInnerTexts()).filter(Boolean)
const times = (id: string) => pressed.filter((x) => x === id).length

for (const [name, id] of [['took the button away', 'ask:one'], ['switched it off', 'ask:two']] as const)
  test.skipIf(!behaviour)(`the agent has the press and ${name}: he is not told it was not sent`, async () => {
    const { p, back } = await lost(id, async (message, p) => {
      await message.edit({ content: `Started ${id}`, components: id === 'ask:one' ? [] : row(id, true) })
      await p.getByText(`Started ${id}`).waitFor()
    })
    await back()
    await p.waitForTimeout(1500)
    expect({ times: times(id), said: await said(p) }).toEqual({ times: 1, said: [] })
    await p.context().close()
  }, 60_000)

test.skipIf(!behaviour)('he leaves the chat after the agent has it: it is asked for again, and nothing says it was not sent', async () => {
  const { p, back } = await lost('ask:leaves')
  await p.locator('.message .send-waiting').waitFor({ timeout: 4000 })
  await p.evaluate((hash) => { location.hash = hash }, `#/c/${f.demo.website.id}`)
  await back()
  await p.waitForTimeout(1500)
  expect({ times: times('ask:leaves'), said: await said(p) }).toEqual({ times: 1, said: [] })
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('he calls it off after the agent has it: he is told it may have been done', async () => {
  const { p, back } = await lost('ask:cancels')
  await p.locator('.message .send-waiting').getByRole('button', { name: 'Cancel' }).click({ timeout: 4000 })
  await p.getByRole('alert').filter({ hasText: 'The change may have been made' }).waitFor({ timeout: 3000 })
  await back()
  await p.waitForTimeout(1500)
  expect(times('ask:cancels')).toBe(1)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a channel he calls off after the hub made it: he is told, also with the form closed', async () => {
  const p = await f.page('desktop')
  const gap = await hubGap(f, p)
  await f.go(p, `#/c/${f.demo.website.id}`)
  await waitFor(() => gap.hellos() > 0)
  let gone = false
  await p.route('**/client/guilds/*/channels', async (r) => {
    await r.fetch()
    await gap.away()
    await r.abort()
    gone = true
  }, { times: 1 })
  await p.locator('.side-title').click()
  await p.getByRole('menuitem', { name: /^Create channel$/i }).click()
  await p.getByPlaceholder('new-channel').fill('made-and-called-off')
  await p.getByRole('dialog').getByRole('button', { name: 'Create Channel' }).click()
  await waitFor(() => gone)
  await p.getByRole('button', { name: 'Waiting for the hub' }).waitFor({ timeout: 4000 })
  await p.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await p.getByRole('alert').filter({ hasText: 'The change may have been made' }).waitFor({ timeout: 3000 })
  expect(await f.hub.twin.prisma.channel.count({ where: { name: 'made-and-called-off' } })).toBe(1)
  await gap.back()
  await p.context().close()
}, 60_000)
