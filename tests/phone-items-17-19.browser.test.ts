// On his iPhone (9 Dec): the Overview opened by itself each time the app started with a session
// waiting on him, and his own profile sheet stood off the screen's foot and sides. A start goes
// where it is sent, as Discord's; a sheet is placed on the screen whatever it was opened from.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Waits on him' })
  await t.send('Started.\n-# *kimaki ⋅ main ⋅ 1m 2s ⋅ 9% ⋅ claude-opus-5-5*')
  await t.send('**Question:** Should the docs move too?')
  await f.hub.sessions.recompute(t.id)
  await f.hub.events.flush()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

test.skipIf(!behaviour)('a phone started with no place and a session waiting on him shows the list, not the Overview', async () => {
  const p = await f.page('phone')
  try {
    await p.goto(f.origin + '/')
    await p.locator('.sidebar.open .channel').first().waitFor()
    await p.waitForTimeout(1500)
    expect(await p.evaluate(() => location.hash)).toBe('')
    expect(await p.locator('.overview').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('his own profile sheet lies on the screen, edge to edge and down to its foot', async () => {
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.sidebar.open').waitFor()
    await p.locator('.user-panel-me').tap()
    const sheet = p.locator('.self-sheet')
    await sheet.waitFor()
    await p.waitForTimeout(500)
    const r = (await sheet.boundingBox())!
    expect([r.x, Math.round(r.x + r.width), Math.round(r.y + r.height)]).toEqual([0, 390, 844])
    const dock = (await sheet.locator('.profile-dock').boundingBox())!
    expect(dock.y + dock.height).toBeLessThanOrEqual(844)
  } finally { await p.context().close() }
}, 60_000)
