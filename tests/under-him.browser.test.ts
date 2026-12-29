// Two things at once on a computer: what he has open goes away under him, and the window changes its form around it.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice, type TestDevice } from './helpers.ts'

let f: Fold, owner: TestDevice, guild: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  owner = await pairedDevice(f.hub, 'desk')
  guild = f.hub.options.config.guildId
}, 120_000)
afterAll(async () => { await f?.stop() })

const make = (name: string, more: object = {}) => owner.json(`/client/guilds/${guild}/channels`, { method: 'POST', json: { type: 0, name, ...more } }) as Promise<{ id: string }>
const drop = (id: string) => owner.fetch(`/client/channels/${id}`, { method: 'DELETE' })
const say = (id: string, content: string) => owner.json(`/client/channels/${id}/messages`, { method: 'POST', json: { content } }) as Promise<{ id: string }>
const at = (p: Page) => p.evaluate(() => location.hash)
const pill = (p: Page) => p.getByRole('alert').getByText('That conversation is no longer available to you')
const first = async () => (await owner.json('/client/state')).channels.filter((c: { type: number }) => c.type === 0).sort((a: { position: number }, b: { position: number }) => a.position - b.position)[0].id as string

test.skipIf(!behaviour).each(['desktop', 'phone'] as const)('a chat deleted under him takes him to its channel, or to the first of its server: %s', async (size) => {
  const beds = await make('beds'), p = await f.page(size)
  try {
    const parent = await f.demo.bot.channels.fetch(beds.id) as unknown as typeof f.demo.kimaki
    const thread = await parent.threads.create({ name: 'Where the roses go' })
    await thread.send('By the wall')
    await parent.threads.create({ name: 'Where the lilies go' })
    await f.go(p, `#/c/${thread.id}`)
    await p.getByText('By the wall').first().waitFor()
    await thread.delete()
    await expect.poll(() => at(p)).toBe(`#/c/${beds.id}`)
    await pill(p).waitFor()
    await p.locator('.composer textarea').waitFor()
    await drop(beds.id)
    const next = await first()
    await expect.poll(() => at(p)).toBe(`#/c/${next}`)
    await p.locator('.composer textarea').waitFor()
    expect(await p.getByText('Channel unavailable').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('one he deletes himself is left without a word of it', async () => {
  const shed = await make('shed'), p = await f.page()
  try {
    await f.go(p, `#/c/${shed.id}`)
    await p.locator('.sidebar .channel', { hasText: 'shed' }).click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Delete Channel' }).click()
    await p.getByPlaceholder('shed', { exact: true }).fill('shed')
    // The hub says it is gone before it answers him.
    await p.route(`**/client/channels/${shed.id}`, async (r) => { const answer = await r.fetch(); await new Promise((done) => setTimeout(done, 500)); await r.fulfill({ response: answer }) })
    await p.getByRole('button', { name: 'Delete Channel', exact: true }).last().click()
    const next = await first()
    await expect.poll(() => at(p), { timeout: 5000 }).toBe(`#/c/${next}`)
    expect(await pill(p).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a channel is made outside of any category when its own went meanwhile', async () => {
  const garden = await make('Garden', { type: 4 }), p = await f.page()
  await make('roses', { parent_id: garden.id })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.sidebar').getByText('Garden').first().click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Create Channel' }).click()
    const dialog = p.getByRole('dialog', { name: 'Create Channel' })
    await dialog.getByText('in Garden').waitFor()
    await dialog.getByPlaceholder('new-channel').fill('tools')
    await drop(garden.id)
    await dialog.getByText('in Garden').waitFor({ state: 'detached' })
    await dialog.getByRole('button', { name: 'Create Channel' }).click()
    await dialog.waitFor({ state: 'detached' })
    const made = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'tools')
    expect(made.parent_id).toBeNull()
  } finally { await p.context().close() }
}, 60_000)
