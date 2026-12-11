// A direct message in the list, as Discord's: a long press on a phone (a right click on a computer)
// shows its name over Profile, Add to Favorites, Mark As Read, Mute conversation and Close DM. Close
// DM takes it off his list until a newer message comes; his other devices follow.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { pairedDevice } from './helpers.ts'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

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
  await p.locator('.rail-item[aria-label="Direct messages"]').first().tap()
  await p.locator('.dm-list').waitFor()
}

test.skipIf(!behaviour)('phone: a long press on a DM row shows its menu; Close DM takes it off the list until a newer message', async () => {
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await dms(p)
    const row = p.locator('.dm-list .dm-row', { hasText: 'robin' })
    const r = (await row.boundingBox())!
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }] })
    await p.waitForTimeout(700)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    const sheet = p.locator('.sheet-layer .sheet')
    await sheet.waitFor()
    expect(await sheet.locator('.sheet-item').allInnerTexts()).toEqual(['Profile', 'Add to Favorites', 'Mark As Read', 'Mute conversation', 'Close DM'])
    // The release that ended the press opened nothing.
    expect(await p.evaluate(() => location.hash)).not.toContain(dm)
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
    await p.locator('.rail-item[aria-label="Direct messages"]').first().click()
    const row = p.locator('.dm-list .dm-row', { hasText: 'robin' })
    await row.click({ button: 'right' })
    const sheet = p.locator('.sheet-layer .sheet')
    await sheet.locator('.sheet-item', { hasText: 'Add to Favorites' }).click()
    await expect.poll(() => p.locator('.dm-list .dm-row').first().innerText()).toContain('robin')
  } finally { await p.context().close() }
}, 60_000)
