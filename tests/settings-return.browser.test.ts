// Phones: Back from a Settings page and in again comes back where he was on it, also on a page
// whose list is read again on the way in and arrives after the page is drawn.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { atRest, backToList, ready, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const devices = Array.from({ length: 40 }, (_, n) => ({ id: `d${n}`, name: `Sample device ${n + 1}`, created_at: 1_700_000_000_000, last_seen_at: 1_700_000_000_000, current: n === 0, online: false, push: false }))

for (const motion of ['no-preference', 'reduce'] as const) test.skipIf(!ready)(`a late Devices list comes back where he left it, ${motion}`, async () => {
  const p = await f.page('phone')
  try {
    await p.emulateMedia({ reducedMotion: motion })
    let reads = 0
    await p.route('**/client/devices', async r => {
      if (r.request().method() !== 'GET') return r.fallback()
      if (++reads > 1) await new Promise(resolve => setTimeout(resolve, 400))
      await r.fulfill({ json: { devices } })
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel-me').tap()
    await p.locator('.profile-dock button').tap()
    await p.locator('.settings-phone-list').waitFor()
    const row = p.locator('.settings-phone-row', { hasText: /^Devices$/ })
    const content = p.locator('.settings-push.page .settings-content')
    await row.tap()
    await p.getByText('Sample device 40').waitFor({ state: 'attached' })
    // The card opens to its rows in one glide: from then on the page is as long as they are.
    await expect.poll(() => content.evaluate(el => { el.scrollTop = 600; return el.scrollTop })).toBe(600)
    await p.goBack()
    await content.waitFor({ state: 'detached' })
    await row.tap()
    await p.getByText('Sample device 40').waitFor({ state: 'attached' })
    expect(reads).toBeGreaterThan(1)
    await expect.poll(() => content.evaluate(el => el.scrollTop)).toBeCloseTo(600, -1)
  } finally { await p.context().close() }
}, 40_000)

// Back to Devices, answered late with `rows` rows; the page is where his place is being kept.
async function back(rows: number) {
  const p = await f.page('phone')
  const hub = await hubGap(f, p)
  let reads = 0
  await p.route('**/client/devices', async r => {
    if (r.request().method() !== 'GET') return r.fallback()
    if (++reads > 1) await new Promise(resolve => setTimeout(resolve, 300))
    await r.fulfill({ json: { devices: reads > 1 ? devices.slice(0, rows) : devices } })
  })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.user-panel-me').tap()
  await p.locator('.profile-dock button').tap()
  await p.locator('.settings-phone-list').waitFor()
  const row = p.locator('.settings-phone-row', { hasText: /^Devices$/ })
  const content = p.locator('.settings-push.page .settings-content')
  await row.tap()
  await p.getByText('Sample device 40').waitFor({ state: 'attached' })
  await expect.poll(() => content.evaluate(el => { el.scrollTop = 600; return el.scrollTop })).toBe(600)
  await p.goBack()
  await content.waitFor({ state: 'detached' })
  // Fewer rows than he left: his place is never reached. The list he saw last would stand there at once and reach it,
  // so it is gone first, as after a connection that was lost.
  if (rows < 40) { await hub.away(); await hub.back(); await p.locator('.offline-notice').waitFor({ state: 'detached' }) }
  await row.tap()
  if (rows < 40) expect(await p.getByText('Sample device 40').count()).toBe(0)
  await p.getByText(`Sample device ${rows}`, { exact: true }).waitFor({ state: 'attached' })
  return { p, content }
}

test.skipIf(!ready)('a move that is not a touch, wheel or key (a screen reader) ends the keeping', async () => {
  // Four rows: 600 cannot be reached, so the keeping would otherwise run on.
  const { p, content } = await back(4)
  try {
    await p.waitForTimeout(300)
    expect(await content.evaluate(el => { el.scrollTop = 0; return el.scrollTop })).toBe(0)
    await p.waitForTimeout(200)
    await content.evaluate(el => { const i = document.createElement('i'); el.append(i); i.remove() })
    await p.waitForTimeout(200)
    expect(await content.evaluate(el => el.scrollTop)).toBe(0)
  } finally { await p.context().close() }
}, 40_000)

test.skipIf(!ready)('turning the phone and back keeps where he was reading, not where he left', async () => {
  const { p, content } = await back(40)
  try {
    await expect.poll(() => content.evaluate(el => el.scrollTop)).toBeCloseTo(600, -1)
    // Beside the rows: one of them would open its page.
    await p.touchscreen.tap(8, 600)
    await content.evaluate(el => { el.scrollTop = 1500 })
    await p.waitForTimeout(200)
    await p.setViewportSize({ width: 844, height: 390 })
    await p.waitForTimeout(500)
    await p.setViewportSize({ width: 390, height: 844 })
    await content.waitFor()
    await p.getByText('Sample device 40').waitFor({ state: 'attached' })
    await expect.poll(() => content.evaluate(el => el.scrollTop)).toBeCloseTo(1500, -1)
  } finally { await p.context().close() }
}, 40_000)

// On its side a phone has room for all of a row, and the rows are drawn another way: what was open behind one went with that.
test.skipIf(!ready)('turning the phone and back has the page behind a row open again, and only that one', async () => {
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await backToList(p)
    await p.locator('.side-title').tap()
    await p.getByRole('menuitem', { name: 'Server Settings' }).tap()
    await p.locator('.settings-phone-row', { hasText: /^Members/ }).tap()
    const page = p.locator('.settings-push.page:not(.behind) .settings-content'), over = p.locator('.settings-behind > .behind')
    const turn = async () => {
      await p.setViewportSize({ width: 844, height: 390 })
      await over.waitFor({ state: 'detached' })
      await p.setViewportSize({ width: 390, height: 844 })
      await page.locator('.settings-item.opens').first().waitFor({ state: 'attached' })
    }
    await page.locator('.settings-item.opens', { hasText: 'Owner' }).tap()
    await over.getByRole('heading', { name: 'Member', exact: true }).waitFor()
    const name = await over.locator('.settings-thing h3').innerText()
    await turn()
    await expect.poll(() => over.locator('.settings-thing h3').allInnerTexts()).toEqual([name])
    await atRest(p)
    await over.getByRole('button', { name: 'Back', exact: true }).tap()
    await over.waitFor({ state: 'detached' })
    // Closed by him it stays so.
    await turn()
    await p.waitForTimeout(400)
    expect(await over.count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
