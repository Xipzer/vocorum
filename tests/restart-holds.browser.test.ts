// What he has open, or has asked for and waits on, when the hub restarts, which every update brings: his rights are the
// same after it, so none of it is closed, left at its top or answered with "access changed".
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold, home = '', there = ''
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const guild = f.demo.kimaki.guild, parent = f.demo.kimaki.parentId
  const a = await guild.channels.create({ name: 'estuary', parent }), b = await guild.channels.create({ name: 'headland', parent })
  await a.send('High water at six')
  for (let i = 0; i < 40; i++) await b.send(`Bracken ${i}`)
  await f.hub.events.flush()
  home = a.id
  there = b.id
}, 90_000)
afterAll(async () => { await f?.stop() })

const hash = (p: Page) => p.evaluate(() => location.hash)
const settled = (p: Page) => p.waitForFunction(() => !document.querySelector('.chat-ghost') && document.getAnimations().every((x) => x.playState !== 'running'))

test.skipIf(!ready)('a phone: Back after a restart brings the list a message was opened from back, where it stood', async () => {
  const p = await f.page('phone', {}, { ios: true })
  try {
    const hub = await hubGap(f, p, true)
    await f.go(p, `#/c/${home}`)
    await p.locator('.chat-history .message').first().waitFor()
    await p.keyboard.press('Control+Shift+F')
    await p.locator('.search-page-field input').fill('Bracken')
    const row = p.locator('[data-result]', { hasText: 'Bracken 17' })
    await row.waitFor()
    await row.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    const y = () => row.evaluate((el) => Math.round(el.getBoundingClientRect().top))
    const before = await y()
    await row.tap()
    await expect.poll(() => hash(p)).toBe(`#/c/${there}`)
    await settled(p)
    await hub.restart('.chat-header')
    await p.locator('.chat-header .menu').first().tap()
    await expect.poll(() => hash(p)).toBe(`#/c/${home}`)
    await expect.poll(() => p.locator('.search-page-field input').inputValue({ timeout: 500 }).catch(() => null)).toBe('Bracken')
    await settled(p)
    await expect.poll(async () => Math.abs((await y()) - before)).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${size}: a reply only he can see stands in the chat as it did`, async () => {
  const p = await f.page(size), replies = f.hub.twin.privateReplies!
  const user = { id: f.owner, username: 'owner' } as never
  const said = replies.create({ id: '5', type: 2, name: 'tides', user }, f.demo.bot.user!.toJSON() as never, home, f.demo.bot.user!.id, { content: 'High water at six, low water at noon' })
  try {
    const hub = await hubGap(f, p)
    await f.go(p, `#/c/${home}`)
    await p.locator('.private-reply', { hasText: 'low water at noon' }).waitFor()
    expect(await hub.restart('.private-reply .ephemeral')).toEqual([expect.stringContaining('Only you can see this')])
  } finally { replies.remove(said.id); await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a computer: "Remove previews" asked before a restart is answered after it', async () => {
  const p = await f.page('desktop')
  try {
    const url = 'https://example.org/tides', thread = await f.demo.website.threads.create({ name: 'Tide tables' })
    const mine = await f.hub.twin.simulateUserMessage({ channelId: thread.id, userId: f.owner, content: `This month ${url}`, embeds: [{ title: 'Tide tables', description: 'High and low water', url }] })
    const hub = await hubGap(f, p)
    await f.go(p, `#/c/${thread.id}`)
    const row = p.locator(`#m-${mine.id}`), accept = p.getByRole('menuitem', { name: 'Remove Previews', exact: true })
    await row.locator('.embed-card').hover()
    await row.getByRole('button', { name: 'Remove link previews', exact: true }).click()
    await accept.waitFor()
    const drawn = await hub.restart('.sheet[role=menu], [role=menu]')
    expect(drawn, 'the question went, or was another').toHaveLength(1)
    await accept.click()
    await row.locator('.embeds').waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a computer: a topic written before a restart and saved after it is saved, with nothing said of access', async () => {
  const p = await f.page('desktop'), sent = Promise.withResolvers<void>()
  try {
    const hub = await hubGap(f, p)
    // As the apps' own shell does with a request that finds no hub: it goes as the hub is back.
    await p.route('**/client/channels/*/settings', async (r) => { await sent.promise; await r.continue() })
    await f.go(p, `#/c/${home}`)
    await p.locator('.side-title').click()
    await p.getByRole('menuitem', { name: 'Server Settings', exact: true }).click()
    const button = (name: string) => p.locator('.settings-layer').getByRole('button', { name, exact: true })
    await button('Channels').click()
    await button('Edit estuary').click()
    const topic = p.getByRole('textbox', { name: 'Topic', exact: true })
    await topic.fill('Low water at noon')
    const asked = p.waitForRequest('**/client/channels/*/settings')
    await topic.press('Control+Enter')
    await asked
    await hub.restart('.settings-layer h2')
    const answered = p.waitForResponse('**/client/channels/*/settings')
    sent.resolve()
    expect((await answered).status()).toBe(200)
    await p.waitForTimeout(300)
    expect(await p.locator('.settings-field [role=alert]').allTextContents()).toEqual([])
    expect(await topic.inputValue()).toBe('Low water at noon')
  } finally { sent.resolve(); await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a computer: a new project whose answer comes after a restart is opened', async () => {
  const p = await f.page('desktop', {}, { windows: true }), made = Promise.withResolvers<void>()
  try {
    const hub = await hubGap(f, p, true), folder = '/projects/tide-notes'
    await rewriteState(p, (s) => ({ ...s, features: ['project-registration'] }))
    const machines = (await f.hub.sessions.machines()).map((m) => ({ ...m, features: ['projects'], registration_id: 'first' }))
    await p.route('**/client/overview', (r) => r.fulfill({ json: { machines, sessions: [] } }))
    await p.route('**/client/machines/workstation/projects*', async (r) => {
      if (r.request().method() === 'GET') return r.fulfill({ json: { registration_id: 'first', root: { path: '/projects/', how: 'chosen' }, projects: [], candidates: [] } })
      await made.promise
      await r.fulfill({ json: { registration_id: 'first', channel_id: there, directory: folder } })
    })
    await f.go(p, `#/c/${home}`)
    await p.getByRole('button', { name: 'New project on workstation' }).click()
    const form = p.getByRole('dialog', { name: 'New project' })
    await form.getByLabel('Project name').fill('Tide notes')
    await expect.poll(() => form.locator('.new-project-folder').textContent()).toBe(folder)
    await form.getByRole('button', { name: 'Create project' }).click()
    await hub.restart('.new-project')
    made.resolve()
    await expect.poll(() => hash(p)).toBe(`#/c/${there}`)
    expect(await form.count()).toBe(0)
  } finally { made.resolve(); await p.context().close() }
}, 60_000)
