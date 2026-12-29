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

test.skipIf(!behaviour)('so does a forum, with a post begun in it, and a thread with its Workspace open', async () => {
  const forum = await make('plans', { type: 15 }), field = await make('field'), p = await f.page()
  const thread = await (await f.demo.bot.channels.fetch(field.id) as unknown as typeof f.demo.kimaki).threads.create({ name: 'Fence it in' })
  try {
    await f.go(p, `#/c/${forum.id}`)
    await p.getByRole('button', { name: /New Post/i }).first().click()
    await p.keyboard.type('A title')
    await drop(forum.id)
    await expect.poll(async () => at(p)).toBe(`#/c/${await first()}`)
    await pill(p).waitFor()
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.chat-header').getByRole('button', { name: 'Workspace' }).first().click()
    await expect.poll(() => at(p)).toContain('?w=')
    await thread.delete()
    await expect.poll(() => at(p)).toBe(`#/c/${field.id}`)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('and one deleted while Settings lies over it does not come back as he closes them', async () => {
  const barn = await make('barn'), p = await f.page()
  try {
    await f.go(p, `#/c/${barn.id}`)
    await p.keyboard.press('Control+,')
    await p.getByRole('dialog', { name: 'User Settings' }).waitFor()
    await drop(barn.id)
    await expect.poll(async () => at(p)).toBe(`#/c/${await first()}`)
    await p.keyboard.press('Escape')
    await p.getByRole('dialog', { name: 'User Settings' }).waitFor({ state: 'detached' })
    await p.locator('.composer textarea').waitFor()
    expect(await at(p)).toBe(`#/c/${await first()}`)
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

test.skipIf(!behaviour)('a category deleted elsewhere leaves the list, with the channels in it outside of any', async () => {
  const yard = await make('Yard', { type: 4 }), p = await f.page()
  for (const name of ['gate', 'fence']) await make(name, { parent_id: yard.id })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const head = p.locator('.sidebar .category-name', { hasText: 'Yard' })
    await head.waitFor()
    await drop(yard.id)
    await head.waitFor({ state: 'detached' })
    for (const name of ['gate', 'fence']) await p.locator('.sidebar .channel', { hasText: name }).waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a channel deleted while he drags it leaves no line in the list, wherever he lets go', async () => {
  const plot = await make('plot'), p = await f.page()
  await make('path')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const row = p.locator('.sidebar .channel', { hasText: 'plot' }), at = (await row.boundingBox())!
    const line = p.locator('.sidebar :is(.drop-before, .drop-after)')
    await p.mouse.move(at.x + 40, at.y + 10)
    await p.mouse.down()
    await p.mouse.move(at.x + 40, at.y - 40, { steps: 8 })
    await line.first().waitFor()
    await drop(plot.id)
    await row.waitFor({ state: 'detached' })
    await line.first().waitFor({ state: 'detached' })
    await p.mouse.move(900, 400, { steps: 4 })
    await p.mouse.up()
    expect(await line.count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

const narrow = async (p: Page) => { await p.setViewportSize({ width: 480, height: 900 }); await p.waitForTimeout(500) }
const wide = async (p: Page) => { await p.setViewportSize({ width: 1440, height: 900 }); await p.waitForTimeout(500) }

test.skipIf(!behaviour)('a window made narrow and wide again: the edit is as tall as its words, and Pinned Messages hangs from its button', async () => {
  const lawn = await make('lawn'), { id } = await say(lawn.id, 'Mow it on Friday'), p = await f.page()
  try {
    await f.go(p, `#/c/${lawn.id}`)
    await p.locator(`#m-${id} .markdown`).click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Edit Message' }).click()
    const box = p.locator('.edit-box textarea'), tall = async () => (await box.boundingBox())!.height, was = await tall()
    await narrow(p)
    await wide(p)
    expect(await tall()).toBe(was)
    await p.keyboard.press('Escape')
    const button = p.locator('.chat-header').getByRole('button', { name: 'Pinned Messages' })
    await button.click()
    const hung = async () => { const a = (await p.locator('.side-panel').boundingBox())!, b = (await button.boundingBox())!; return Math.round(a.x + a.width - b.x - b.width) }
    const right = await hung()
    await narrow(p)
    await wide(p)
    expect(Math.abs((await hung()) - right)).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a thread at the side covers a window made as narrow as a phone', async () => {
  const p = await f.page()
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.thread-card, .thread-chip').first().click()
    const panel = p.locator('.side-panel.split-panel')
    await panel.locator('.composer textarea').waitFor()
    await narrow(p)
    expect(await panel.boundingBox()).toMatchObject({ x: 0, width: 480 })
    await wide(p)
    expect((await panel.boundingBox())!.width).toBeLessThan(700)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a role and a half typed invite are still open as the window is made narrow and wide', async () => {
  const p = await f.page()
  await owner.json(`/client/guilds/${guild}/roles`, { method: 'POST', json: { name: 'Pickers' } })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.side-title').click()
    await p.getByRole('menuitem', { name: 'Invite to Server' }).click()
    const name = p.getByPlaceholder('sam')
    await name.fill('quinn')
    for (const width of [480, 1440]) {
      await p.setViewportSize({ width, height: 900 })
      await expect.poll(() => name.inputValue()).toBe('quinn')
    }
    await p.locator('.settings-nav-item', { hasText: /^Roles$/ }).click()
    await p.locator('.settings-layer').getByRole('button', { name: 'Edit Pickers' }).click()
    const role = p.locator('.settings-layer').getByRole('textbox', { name: 'Role Name' })
    for (const width of [1440, 480, 1440]) {
      await p.setViewportSize({ width, height: 900 })
      await expect.poll(() => role.inputValue()).toBe('Pickers')
    }
  } finally { await p.context().close() }
}, 60_000)
