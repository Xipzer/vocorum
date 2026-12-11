// Discord's You Bar on a phone (its FAQ, 4 Jun 2026): "Long-press your avatar to jump straight into
// Settings"; a long press elsewhere on the bar is the status menu (nav-batch4). NAV0200.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

test.skipIf(!behaviour)('phone: a long press on his avatar in the user panel opens Settings, not his status or his card', async () => {
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    const face = (await p.locator('.user-panel-me .member-avatar').boundingBox())!
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: face.x + face.width / 2, y: face.y + face.height / 2 }] })
    await p.waitForTimeout(700)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await p.locator('.settings-layer').waitFor()
    await p.waitForTimeout(300)
    expect(await p.locator('.self-sheet').count()).toBe(0)
    expect(await p.locator('.sheet-layer .sheet', { hasText: 'Do Not Disturb' }).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
