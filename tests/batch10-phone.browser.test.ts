// Parity batch 10 on a phone: the channel start's Edit channel is Discord's small link in the theme's
// link colour with a finger's touch area (1943/005); the computer keeps its button.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { shownText } from './helpers.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

test.skipIf(!behaviour)('phone: Edit channel is a small link in the link colour, 18 tall, with a 44pt touch area', async () => {
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const link = p.locator('.channel-start .start-edit')
    await link.waitFor()
    expect(await shownText(link)).toBe('Edit channel')
    const got = await link.evaluate((el) => {
      const s = getComputedStyle(el), a = getComputedStyle(el, '::after'), root = getComputedStyle(document.documentElement)
      const probe = document.createElement('span'); probe.style.color = root.getPropertyValue('--link'); document.body.append(probe)
      const link = getComputedStyle(probe).color; probe.remove()
      return { h: Math.round(el.getBoundingClientRect().height), color: s.color === link, bg: s.backgroundColor, touch: Math.round(el.getBoundingClientRect().height - 2 * parseFloat(a.top)) }
    })
    expect(got).toEqual({ h: 18, color: true, bg: 'rgba(0, 0, 0, 0)', touch: 44 })
    await link.tap()
    await p.locator('.settings-layer').waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: Edit Channel stays a button', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.channel-start').getByRole('button', { name: 'Edit Channel' }).waitFor()
  } finally { await p.context().close() }
}, 60_000)
