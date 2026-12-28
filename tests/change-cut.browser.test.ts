// The app around the page answers for a change on a line that died (hub.rs `unanswered`): the hub may have made it, so it is
// never said to have failed, what the hub has is read, and only what the hub knows again is asked again.

import fs from 'node:fs'
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Events, type AnyThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { UNSURE } from '../web/src/failure.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice, rewriteState, waitFor } from './helpers.ts'

let f: Fold
const pressed: string[] = []
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  f.demo.bot.removeAllListeners(Events.InteractionCreate)
  f.demo.bot.on(Events.InteractionCreate, (i) => {
    if (!i.isButton()) return
    pressed.push(i.customId)
    void i.deferUpdate().catch(() => {})
  })
}, 60_000)
afterAll(async () => { await f?.stop() })

test('the app says it in the words the page knows', () => {
  expect(fs.readFileSync(new URL('../apps/desktop/src-tauri/src/hub.rs', import.meta.url), 'utf8')).toContain(`pub const UNANSWERED: &str = "${UNSURE}";`)
})

/** The first `method` to `path` reaches the hub, and its answer is cut; `always`: that of each. Every one of them is kept. */
async function cut(p: Page, method: string, path: string, always = false) {
  const asked: string[] & { again?: unknown[] } = []
  asked.again = []
  await p.route(path, async (r) => {
    if (r.request().method() !== method) return r.fallback()
    asked.push(r.request().postData() ?? '')
    asked.again!.push(r.request().headers()['x-vocorum-again'])
    if (asked.length > 1 && !always) return r.continue()
    await r.fetch()
    await r.fulfill({ status: 502, headers: { 'x-vocorum-app': 'no-connection' }, json: { error: UNSURE, reason: 'no-connection' } })
  })
  return asked
}
const note = (p: Page) => p.getByRole('alert').filter({ hasText: 'The change may have been made' })

test.skipIf(!behaviour)('who may see a channel: asked for once, not said to have failed, and what the hub has is read and shown', async () => {
  const p = await f.page('desktop')
  const { id } = await f.demo.kimaki.guild.channels.create({ name: 'cut-off' })
  await f.go(p, `#/c/${id}`)
  const asked = await cut(p, 'PUT', `**/client/channels/${id}/private`)
  await p.getByRole('button', { name: 'Add members or roles' }).click()
  const layer = p.locator('.settings-layer'), choice = layer.getByRole('switch', { name: 'Private channel' })
  let read = 0
  p.on('request', (r) => { if (new URL(r.url()).pathname === '/client/state') read++ })
  await choice.click()
  await note(p).first().waitFor({ timeout: 5000 })
  await waitFor(async () => read > 0 && await choice.getAttribute('aria-checked') === 'true')
  await p.waitForTimeout(3000)
  expect(asked.length).toBe(1)
  expect(asked.again).toEqual([undefined])
  expect(await choice.getAttribute('aria-checked')).toBe('true')
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)("an agent's button: asked again as the same press, which the agent gets once", async () => {
  const thread = await f.demo.bot.channels.fetch(f.demo.thread.id)
  await (thread as AnyThreadChannel).send({ content: 'Shall I?', components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId('ask:cut').setLabel('Go on then').setStyle(ButtonStyle.Primary))] })
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.thread.id}`)
  const asked = await cut(p, 'POST', '**/client/interactions')
  await p.getByRole('button', { name: 'Go on then' }).click()
  await waitFor(() => asked.length > 1)
  await p.waitForTimeout(2000)
  const attempts = asked.map((body) => (JSON.parse(body) as { attempt: string }).attempt)
  expect(attempts.length).toBe(2)
  // The app need not wait for proof that the line is dead.
  expect(asked.again).toEqual(['1', '1'])
  expect(new Set(attempts).size).toBe(1)
  expect(pressed).toEqual(['ask:cut'])
  expect(await note(p).count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)("an agent's button whose answer is cut each time: the agent gets it once, and he is not told that it was not sent", async () => {
  const thread = await f.demo.bot.channels.fetch(f.demo.thread.id)
  await (thread as AnyThreadChannel).send({ content: 'And now?', components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId('ask:always').setLabel('Once more').setStyle(ButtonStyle.Primary))] })
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.thread.id}`)
  const asked = await cut(p, 'POST', '**/client/interactions', true)
  await p.getByRole('button', { name: 'Once more' }).click()
  await note(p).first().waitFor({ timeout: 15_000 })
  await p.waitForTimeout(2000)
  expect(new Set(asked.map((body) => (JSON.parse(body) as { attempt: string }).attempt)).size).toBe(1)
  expect(asked.length).toBe(2)
  expect(pressed.filter((id) => id === 'ask:always')).toEqual(['ask:always'])
  expect(await p.getByText('was not sent').count()).toBe(0)
  await p.context().close()
}, 60_000)

const settings = async (p: Page, name: string) => {
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.getByRole('button', { name: 'Open settings' }).first().click()
  await p.locator('.settings-nav-item').filter({ hasText: new RegExp(`^${name}$`) }).click()
}
// Lists a page has of its own are in no state of the hub's: they are read anew as well.
test.skipIf(!behaviour)('Settings, Secrets: one removed is gone from the list, though its answer was cut', async () => {
  const p = await f.page('desktop')
  const mine = await pairedDevice(f.hub, 'loft')
  for (const name of ['TIDE_KEY', 'HARBOUR_KEY']) await mine.json('/client/secrets', { method: 'POST', json: { name, value: 'made-up', machines: [] } })
  await settings(p, 'Secrets')
  const row = (name: string) => p.locator('.settings-list-row', { hasText: name })
  await row('HARBOUR_KEY').waitFor()
  const asked = await cut(p, 'DELETE', '**/client/secrets/TIDE_KEY')
  await row('TIDE_KEY').getByRole('button', { name: 'Remove' }).click()
  await p.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click()
  await row('TIDE_KEY').waitFor({ state: 'detached', timeout: 5000 })
  expect(await row('HARBOUR_KEY').count()).toBe(1)
  expect(asked.length).toBe(1)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('Settings, Devices: one signed out is gone from the list, and a name he is writing stays in its field', async () => {
  const p = await f.page('desktop')
  for (const name of ['Old tablet', 'Attic']) await pairedDevice(f.hub, name)
  await settings(p, 'Devices')
  const row = (name: string) => p.locator('.settings-list-row', { hasText: name })
  await row('Attic').waitFor()
  await cut(p, 'DELETE', '**/client/devices/*')
  await row('Old tablet').getByRole('button', { name: 'Log Out' }).click()
  await p.getByRole('alertdialog').getByRole('button', { name: 'Log Out' }).click()
  await p.waitForTimeout(300)
  await row('Attic').getByRole('button', { name: 'Rename' }).click()
  const field = p.getByRole('textbox', { name: 'Device name' })
  await field.fill('Attic desk')
  await row('Old tablet').waitFor({ state: 'detached', timeout: 5000 })
  expect(await field.inputValue()).toBe('Attic desk')
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('Settings, Passes: one ended says so, and the list is read once for it', async () => {
  const p = await f.page('desktop')
  const at = Date.now(), pass = (id: string, name: string) => ({ id, thread: f.demo.thread.id, name, calls: null, from: null, made_at: at, unused_until: at + 6 * 3_600_000, ends_at: at + 86_400_000, used_at: null, ended_at: null as number | null, why: null as string | null, log: [], questions: [] })
  const passes = [pass('one', 'Harbour plan'), pass('two', 'Tide table')]
  let reads = 0
  await rewriteState(p, (s) => ({ ...s, features: [...(s.features ?? []).filter((x) => !x.startsWith('passes-')), 'passes-v1'] }))
  await p.route('**/client/passes', (r) => { reads++; return r.fulfill({ json: { on: true, switched: false, able: true, why: null, passes, friends: [] } }) })
  await p.route('**/client/passes/*', (r) => {
    Object.assign(passes.find((x) => r.request().url().endsWith(x.id))!, { ended_at: Date.now(), why: 'you' })
    return r.fulfill({ status: 502, headers: { 'x-vocorum-app': 'no-connection' }, json: { error: UNSURE, reason: 'no-connection' } })
  })
  await settings(p, 'Passes')
  const row = (name: string) => p.locator('.settings-item', { hasText: name })
  await row('Tide table').waitFor()
  await row('Harbour plan').getByRole('button', { name: 'End' }).click()
  await row('Harbour plan').getByText(/^Ended/).waitFor({ timeout: 5000 })
  expect(await row('Tide table').getByRole('button', { name: 'End' }).count()).toBe(1)
  const before = reads
  await p.waitForTimeout(2500)
  expect(reads).toBe(before)
  await p.context().close()
}, 60_000)
