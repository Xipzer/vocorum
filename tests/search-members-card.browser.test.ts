// Search's Members tab on a phone, as Discord iOS's (his crawl 2130/040) and as our own channel
// page: the people in a rounded group card under "Online — N", each with their status on their
// picture; a tap still searches their messages (from:). A computer keeps its plain list. (MEM-002)

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (behaviour) await f.stop() })

test.skipIf(!behaviour)('a phone: search Members lists people in a group card with their status, and a tap searches their messages', async () => {
  const p = await f.page('phone', {}, { touch: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header').getByRole('button', { name: /search/i }).first().tap()
    await p.getByRole('tab', { name: /Members/ }).first().tap()
    const card = p.locator('.member-card').first()
    await card.waitFor()
    expect(await p.locator('.search-head').allInnerTexts()).toContain('Online — 2')
    expect(await card.locator('button.member').count()).toBe(2)
    expect(await card.locator('button.member .member-avatar > .presence.online').count()).toBe(2)
    const r = await card.evaluate((el) => parseFloat(getComputedStyle(el).borderTopLeftRadius))
    expect(r).toBeGreaterThan(0)
    await card.locator('button.member', { hasText: 'owner' }).tap()
    await expect.poll(() => p.locator('.search-page-field input').first().inputValue()).toContain('from:owner')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a computer keeps the plain list', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    expect(await p.locator('.search-page .member-card').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
