// A link put into Connect with someone, on a line that is slow or gone: the field says that it is being read, and what did
// not reach the hub is tried again with a press, not by putting the link in a second time.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { backToList, behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: the field of a link waits with a ring, and Retry reads it again`, async () => {
  const phone = size === 'phone', p = await f.page(size, {}, phone ? { ios: true, touch: true } : {})
  try {
    await rewriteState(p, (state) => ({ ...state, hub_owner: true, features: [...(state.features ?? []), 'connect-v1'] }))
    let gone = false, asked = 0
    await p.route('**/client/friends/look', async (r) => {
      asked++
      await new Promise((done) => setTimeout(done, 1200))
      await (gone ? r.abort() : r.fulfill({ json: { name: 'Robin', until: Date.now() + 60_000 } })).catch(() => {})
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    if (phone) await backToList(p)
    await p.getByRole('button', { name: 'Direct Messages' }).click()
    await p.getByRole('button', { name: 'New Message', exact: true }).last().click()
    await p.locator('.sheet-item, .menu-item, [role=menuitem]').filter({ hasText: 'Connect with someone' }).last().click()
    const field = p.getByLabel('Got a link?'), ring = p.locator('.connect .paste-field .send-mark')
    await field.waitFor()
    gone = true
    await field.fill('https://example.com/connect#a-made-up-link-of-robin')
    await ring.waitFor({ timeout: 900 })
    // In the field, in the middle of its height, at the end where Paste was.
    const [a, b] = [(await field.boundingBox())!, (await ring.boundingBox())!]
    expect(Math.abs(b.y + b.height / 2 - a.y - a.height / 2)).toBeLessThanOrEqual(1)
    expect(a.x + a.width - b.x - b.width).toBeGreaterThanOrEqual(8)
    expect(a.x + a.width - b.x - b.width).toBeLessThanOrEqual(20)
    const pill = p.locator('.error-pill')
    await pill.getByRole('button', { name: 'Retry' }).waitFor()
    await ring.waitFor({ state: 'detached' })
    gone = false
    await pill.getByRole('button', { name: 'Retry' }).click()
    await ring.waitFor({ timeout: 900 })
    await p.getByRole('dialog', { name: 'Connect with Robin?' }).waitFor()
    expect(asked).toBe(2)
  } finally { await p.context().close() }
}, 60_000)
