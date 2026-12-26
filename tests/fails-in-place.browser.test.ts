// What the app says of a press that failed makes its room in one move: nothing beside it leaps, and a menu beside a menu
// stays on the side it opened on, however long its words are.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { await f?.stop() })

const leapt = async (p: Page) => (await leaps(p)).found.map((l) => `${l.what} at ${l.at} ms by ${l.x}, ${l.y}`)

test.skipIf(!behaviour)('phone: an answer the hub refuses, given in the Threads tab: the arrow of its card goes along', async () => {
  await f.demo.thread.send({ content: 'May I run it?', components: [{ type: 1, components: [{ type: 2, style: 3, label: 'Accept', custom_id: 'yes' }, { type: 2, style: 2, label: 'Deny', custom_id: 'no' }] }] } as never)
  await f.hub.events.flush()
  const p = await f.page('phone', {}, { touch: true, motion: true })
  try {
    await p.route('**/client/**', (r) => r.request().method() === 'POST' ? r.fulfill({ status: 500, json: { message: 'no' } }) : r.fallback())
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header .chat-title').tap()
    await p.locator('.side-panel').getByRole('tab', { name: 'Threads' }).tap()
    const card = p.locator('.panel-thread', { has: p.locator('.action-row') }).first()
    await card.waitFor()
    await p.waitForTimeout(1000)
    await watchLeaps(p)
    await card.locator('.action-row .button').first().tap()
    await card.locator('.error').waitFor()
    await p.waitForTimeout(800)
    expect(await leapt(p)).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('desktop: a menu beside a menu stays on its side when what it says is longer than what it said while it loaded', async () => {
  const p = await f.page({ width: 1440, height: 900 }, {}, { motion: true })
  try {
    await p.route('**/client/devices', async (r) => { await new Promise((done) => setTimeout(done, 500)); await r.fulfill({ status: 403, json: { message: 'Missing Permissions', code: 50013 } }) })
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.locator('.chat-header').getByRole('button', { name: 'More' }).click()
    await p.getByRole('menuitem', { name: 'Open on Another Device' }).click()
    const menus = p.locator('.sheet.plain'), side = async () => { const [at, by] = [await menus.first().boundingBox(), await menus.last().boundingBox()]; return by!.x < at!.x ? 'left' : 'right' }
    await p.getByText('Looking for your devices').waitFor({ state: 'attached' })
    const was = await side()
    await p.locator('.sheet .not-loaded').waitFor()
    expect([await menus.count(), was, await side()]).toEqual([2, 'left', 'left'])
  } finally { await p.context().close() }
}, 60_000)
