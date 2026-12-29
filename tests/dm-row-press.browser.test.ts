// A direct message in the list, as Discord's: a long press on a phone (a right click on a computer)
// shows its name over Profile, Add to Favorites, Mark As Read (or Mark Unread), Mute Conversation and Close DM. Close
// DM takes it off his list until a newer message comes; his other devices follow.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { memberDevice, pairedDevice, rewriteState, shownTexts } from './helpers.ts'
import { backToList, behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'
import { holdRow } from './hold-in-view.ts'

let f: Fold
let owner: Awaited<ReturnType<typeof pairedDevice>>
let dm = ''

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  owner = await pairedDevice(f.hub, 'dm-maker')
  const invite = await owner.json(`/client/guilds/${f.hub.options.config.guildId}/invites`, { method: 'POST', json: { username: 'robin' } })
  dm = (await owner.json('/client/dms', { method: 'POST', json: { user_id: invite.user.id } })).id
  await owner.json(`/client/channels/${dm}/messages`, { method: 'POST', json: { content: 'The latch is ordered.' } })
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const dms = async (p: Page) => {
  await p.locator('.rail-item[aria-label="Direct Messages"]').first().tap()
  await p.locator('.dm-list').waitFor()
}

test.skipIf(!behaviour)('phone: a long press on a DM row shows its menu; Close DM takes it off the list until a newer message', async () => {
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await backToList(p)
    await dms(p)
    const row = p.locator('.dm-list .dm-row', { hasText: 'robin' })
    const sheet = p.locator('.sheet-layer .sheet')
    if (engine === 'webkit') await holdRow(row)
    else {
      const r = (await row.boundingBox())!
      const cdp = await p.context().newCDPSession(p)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }] })
      await p.waitForTimeout(700)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    await sheet.waitFor()
    expect(await shownTexts(sheet.locator('.sheet-item'))).toEqual(['Profile', 'Add to Favorites', 'Mark Unread', 'Mute Conversation', 'Close DM'])
    // The release that ended the press opened nothing.
    expect(await p.evaluate(() => location.hash)).not.toContain(dm)
    await sheet.locator('.sheet-item', { hasText: 'Close DM' }).tap()
    await row.waitFor({ state: 'detached' })
    await p.getByRole('button', { name: 'Undo', exact: true }).tap()
    await row.waitFor()
    await holdRow(row)
    await sheet.locator('.sheet-item', { hasText: 'Close DM' }).tap()
    await row.waitFor({ state: 'detached' })
    // A newer message brings it back.
    await owner.json(`/client/channels/${dm}/messages`, { method: 'POST', json: { content: 'And the hinge.' } })
    await row.waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: a right click on a DM row is the same menu; Add to Favorites puts it first', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.rail-item[aria-label="Direct Messages"]').first().click()
    const row = p.locator('.dm-list .dm-row', { hasText: 'robin' })
    await row.click({ button: 'right' })
    const sheet = p.locator('.sheet-layer .sheet')
    await sheet.locator('.sheet-item', { hasText: 'Add to Favorites' }).click()
    await expect.poll(() => p.locator('.dm-list .dm-row').first().innerText()).toContain('robin')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('Ctrl+1 takes the DM rail route and Copy ID is developer-only', async () => {
  const p = await f.page('desktop', {}, { windows: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.keyboard.press('Control+1')
    expect.soft(await p.locator('.dm-list').count()).toBe(1)
    if (!await p.locator('.dm-list').count()) await p.locator('.rail-item[aria-label="Direct Messages"]').first().click()
    const row = p.locator(`.dm-row[data-nav="${dm}"]`)
    const copy = p.locator('.sheet-item', { hasText: 'Copy Channel ID' })
    await row.click({ button: 'right' })
    await p.locator('.sheet-item', { hasText: 'Close DM' }).waitFor()
    expect(await copy.count()).toBe(0)
    await p.keyboard.press('Escape')
    await p.locator('.sheet').waitFor({ state: 'detached' })
    await p.evaluate(() => {
      localStorage.setItem('developer-mode', '1')
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (value: string) => { document.body.dataset.copied = value } } })
    })
    await row.click({ button: 'right' })
    await p.locator('.sheet-item', { hasText: 'Close DM' }).waitFor()
    expect(await copy.count()).toBe(1)
    await copy.click()
    await expect.poll(() => p.evaluate(() => document.body.dataset.copied)).toBe(dm)
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!behaviour)('a message newer than a delayed close keeps the selected DM and draft', async () => {
  const p = await f.page('desktop')
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  try {
    await f.go(p, `#/c/${dm}`)
    const draft = p.locator('.composer textarea').first()
    await draft.fill('Garden draft')
    let paused = false
    const endpoint = `**/client/closed-dms/${dm}`
    await p.route(endpoint, async r => {
      if (r.request().method() !== 'PUT') return r.continue()
      const response = await r.fetch()
      paused = true
      await held
      await r.fulfill({ response })
    })
    const row = p.locator(`.dm-row[data-nav="${dm}"]`)
    await row.click({ button: 'right' })
    await p.locator('.sheet-item', { hasText: 'Close DM' }).click()
    await expect.poll(() => paused).toBe(true)
    const next = await owner.json(`/client/channels/${dm}/messages`, { method: 'POST', json: { content: 'Arrived while closing' } })
    await p.locator(`#m-${next.id}`).waitFor()
    const closed = p.waitForResponse(endpoint)
    release()
    await closed
    await p.waitForTimeout(250) // Let the reply's route change, if any, finish.
    expect(new URL(p.url()).hash).toBe(`#/c/${dm}`)
    expect(await row.evaluate(el => el.classList.contains('active'))).toBe(true)
    expect(await draft.inputValue()).toBe('Garden draft')
  } finally { release(); await p.context().close() }
}, 30_000)

test.skipIf(!behaviour)('a DM rising across a hidden list keeps the same visible conversation on return', async () => {
  const p = await f.page({ width: 1400, height: 770 })
  try {
    const invite = await owner.json(`/client/guilds/${f.demo.website.guildId}/invites`, { method: 'POST', json: { username: 'fern' } })
    const other = await owner.json('/client/dms', { method: 'POST', json: { user_id: invite.user.id } })
    await owner.json(`/client/channels/${other.id}/messages`, { method: 'POST', json: { content: 'Earlier message' } })
    const middle = BigInt(Date.now() - 1420070400000) << 22n
    await rewriteState(p, state => ({ ...state, private_channels: [...(state.private_channels ?? []), ...Array.from({ length: 48 }, (_, i) => ({
      id: String(81000 + i), type: 1, last_message_id: String(middle + BigInt(i)), recipients: [{ id: String(71000 + i), username: `garden${i}` }],
    }))] }))
    await f.go(p, `#/c/${dm}`)
    const row = p.locator('.dm-row[data-nav="81023"]')
    const y = () => row.evaluate(el => el.getBoundingClientRect().top - el.closest('.dm-list')!.getBoundingClientRect().top)
    await row.evaluate(el => el.scrollIntoView({ block: 'center' }))
    const before = await y()
    await p.locator('.rail-item[title="Home"]').click()
    await row.waitFor({ state: 'detached' })
    await owner.json(`/client/channels/${other.id}/messages`, { method: 'POST', json: { content: 'Newer than the visible rows' } })
    await f.hub.events.flush()
    await p.locator('.rail-item[aria-label="Direct Messages"]').first().click()
    await row.waitFor()
    expect(await y()).toBeCloseTo(before, 0)
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!behaviour)('in a chat in which nobody ever wrote Mark As Read stands grey', async () => {
  const other = await memberDevice(f.hub, 'quinn')
  await owner.json('/client/dms', { method: 'POST', json: { recipient_id: other.userId } })
  await owner.json(`/client/guilds/${f.hub.options.config.guildId}/channels`, { method: 'POST', json: { type: 0, name: 'bare' } })
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.sidebar .channel', { hasText: 'bare' }).first().click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Copy Link' }).waitFor()
    expect(await p.getByRole('menuitem', { name: 'Mark As Read' }).isDisabled()).toBe(true)
    await p.keyboard.press('Escape')
    await p.locator('.rail-item[aria-label="Direct Messages"]').first().click()
    await p.locator('.dm-list .dm-row', { hasText: 'quinn' }).click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Close DM' }).waitFor()
    expect(await p.getByRole('menuitem', { name: 'Mark As Read' }).isDisabled()).toBe(true)
  } finally { await p.context().close() }
}, 60_000)
