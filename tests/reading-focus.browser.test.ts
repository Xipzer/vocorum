// What a window tells the hub about its chat: beside another program it is seen and not read, so its chat alerts.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const owner = () => f.hub.options.config.ownerUserId
const readers = (chat: string) => f.hub.events.reading(owner(), chat).size
// The test browser gives every page the focus: what the system would say is put in its place.
const system = (p: Page, focused: boolean) => p.evaluate((on) => {
  document.hasFocus = () => on
  window.dispatchEvent(new Event(on ? 'focus' : 'blur'))
}, focused)

test.skipIf(!ready)('on a computer a chat is being read while its window has the focus', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await expect.poll(() => readers(f.demo.website.id)).toBe(1)
    await system(p, false)
    await expect.poll(() => readers(f.demo.website.id)).toBe(0)
    await system(p, true)
    await expect.poll(() => readers(f.demo.website.id)).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('on a phone a chat on the screen is being read, whatever the page says of its focus', async () => {
  const p = await f.page('phone', { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await expect.poll(() => readers(f.demo.website.id)).toBe(1)
    await system(p, false)
    await p.waitForTimeout(500)
    expect(readers(f.demo.website.id)).toBe(1)
  } finally { await p.context().close() }
}, 60_000)
