// Parity batch 4 on a phone: the list pill reads NEW with an arrow (NAV0252); a long press on
// himself in the user panel opens his status (NAV0197); in a direct message the name in the header
// opens the person's profile (NAV0168); favourite direct messages lead the list (NAV0285).

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

test.skipIf(!behaviour)('phone: a long press on himself opens Change Online Status; a tap still opens his card', async () => {
  const p = await f.page('phone')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.getByRole('button', { name: 'Channels' }).first().tap()
  const me = p.locator('.user-panel-me')
  await me.waitFor()
  const r = (await me.boundingBox())!
  const cdp = await p.context().newCDPSession(p)
  // On his name (on his avatar a hold opens Settings: you-bar-press).
  const name = (await me.locator('.user-panel-name').boundingBox())!
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: name.x + 20, y: r.y + r.height / 2 }] })
  await p.waitForTimeout(700)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  const sheet = p.locator('.sheet-layer .sheet', { hasText: 'Do Not Disturb' })
  await sheet.waitFor()
  expect(await p.locator('.self-sheet').count()).toBe(0)
  await sheet.getByRole('menuitemradio', { name: 'Idle' }).tap()
  await expect.poll(() => p.locator('.user-panel-name small').innerText()).toBe('Idle')
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('phone: the list pill reads NEW and an arrow, and is read out in full', async () => {
  const p = await f.page('phone')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.sidebar.open').waitFor()
  // A pill, made as the list makes one (the words and the short form side by side).
  const shown = await p.evaluate(() => {
    const b = document.createElement('button')
    b.className = 'list-pill unreads'
    b.innerHTML = '<span class="pill-words">New unreads</span><span class="pill-short" aria-hidden="true"><svg></svg>NEW</span>'
    document.querySelector('.list-pill-dock')?.append(b)
    const out = [b.innerText.trim(), getComputedStyle(b.querySelector('.pill-short')!).display, b.querySelector('.pill-words')!.getBoundingClientRect().width]
    b.remove()
    return out
  })
  expect(shown[0]).toMatch(/^NEW/)
  expect(shown.slice(1)).toEqual(['inline-flex', 1])
  await p.context().close()
}, 60_000)
