// Phones: Back from a Settings page and in again comes back where he was on it, also on a page
// whose list is read again on the way in and arrives after the page is drawn.
import type { Locator } from 'playwright-core'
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

test.skipIf(!ready)('Server Settings on a computer: another page opens at its top, however far down he was on the one before', async () => {
  const p = await f.page({ width: 1440, height: 420 })
  try {
    await f.go(p, '#/channels')
    await p.locator('.side-title').click()
    await p.getByRole('menuitem', { name: 'Server Settings' }).click()
    const main = p.locator('.settings-layer > .settings-main'), picked = p.locator('.settings-nav-item[aria-current="page"]')
    for (const name of ['Members', 'Permissions', 'Members']) {
      await p.locator('.settings-nav-item', { hasText: name }).first().click()
      await expect.poll(() => picked.innerText()).toContain(name)
      await p.waitForTimeout(500)
      expect(await main.evaluate((el) => el.scrollTop), name).toBe(0)
      await main.evaluate((el) => { el.scrollTop = 300 })
      await p.waitForTimeout(300)
      expect(await main.evaluate((el) => el.scrollTop), name).toBeGreaterThan(60)
    }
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

// The part of the page that holds them is drawn another way on its side: what he made and typed goes along, there and back.
test.skipIf(!ready)('turning the phone keeps the code he made and the name he typed, and the two pages they stand on in their order', async () => {
  const p = await f.page('phone'), over = p.locator('.settings-behind > .behind'), titles = () => over.locator('h1').allTextContents()
  const turn = (side: boolean) => p.setViewportSize(side ? { width: 844, height: 390 } : { width: 390, height: 844 })
  const code = (n: number) => p.locator('.settings-layer').getByText(`K7M 2Q${n}`, { exact: true }), name = p.getByLabel('Device name')
  let made = 0
  await p.route('**/client/devices/pair', (r) => r.fulfill({ json: { id: `c${++made}`, places: 1, taken: [], code: `K7M2Q${made}`, expires_at: Date.now() + 600_000, hub: null, qr: `http://203.0.113.7:47080/?code=ABCDEFGHJK&h=lighthouse.example.com&p=47443&fp=${'ab12'.repeat(16)}`, app_link: null, downloads: [] } }))
  await p.route('**/client/codes/*', (r) => r.fulfill({ json: { open: true, taken: [], places: 1 } }))
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await backToList(p)
    await p.locator('.user-panel-me').tap()
    await p.locator('.profile-dock button').tap()
    await p.locator('.settings-phone-row', { hasText: /^Devices$/ }).tap()
    await p.getByRole('button', { name: 'Add a device' }).tap()
    await over.getByRole('button', { name: 'Make a code' }).tap()
    await code(1).waitFor()
    await over.getByRole('button', { name: 'Advanced setup' }).tap()
    await name.fill('Kitchen iPad')
    await turn(true)
    await over.first().waitFor({ state: 'detached' })
    await code(1).waitFor()
    expect(await name.inputValue()).toBe('Kitchen iPad')
    await turn(false)
    await expect.poll(titles).toEqual(['Add a device', 'Advanced setup'])
    expect(await name.inputValue()).toBe('Kitchen iPad')
    await atRest(p)
    // Each Back takes off the one on top.
    await over.last().getByRole('button', { name: 'Back', exact: true }).tap()
    await expect.poll(titles).toEqual(['Add a device'])
    await atRest(p)
    await code(1).waitFor()
    await over.getByRole('button', { name: 'Back', exact: true }).tap()
    await expect.poll(titles).toEqual([])
    // One he makes on its side has its page as the phone is upright again.
    await turn(true)
    await p.getByRole('button', { name: 'Make a code' }).tap()
    await code(2).waitFor()
    await turn(false)
    await expect.poll(titles).toEqual(['Add a device'])
    await code(2).waitFor()
    expect(made).toBe(2)
  } finally { await p.context().close() }
}, 60_000)

// On its side a phone has the room for what stood on those pages, a window made wide is a computer's: they are drawn anew both times.
// (A window he makes narrow again has a phone's page with that room on the way.)
const UPRIGHT = { width: 390, height: 460 }
for (const [what, screen, there, back] of [['the phone', 'phone', { width: 844, height: 390 }, [UPRIGHT]], ['a narrow window', 'desktop', { width: 1280, height: 800 }, [{ width: 720, height: 700 }, UPRIGHT]]] as const)
test.skipIf(!ready)(`turning ${what} and back has the pages behind a row again at once, each where he was in it; one he opens anew begins at its top`, async () => {
  const p = await f.page(screen), over = p.locator('.settings-behind > .behind'), press = async (what: Locator) => { if (screen === 'phone') await what.tap(); else await what.click() }
  // How far each is, and what brought the one on top.
  const read = () => over.evaluateAll((pages) => ({ tops: pages.map((page) => Math.round(page.querySelector('.settings-content')!.scrollTop)), titles: pages.map((page) => page.querySelector('h1')!.textContent), came: pages.length ? getComputedStyle(pages.at(-1)!).animationName : '' }))
  // Nearly to its end.
  const down = (page: Locator) => expect.poll(() => page.locator('.settings-content').evaluate((el) => { el.scrollTop = el.scrollHeight - el.clientHeight - 8; return el.scrollTop })).toBeGreaterThan(20)
  await p.route('**/client/devices/pair', (r) => r.fulfill({ json: { id: 'c1', places: 1, taken: [], code: 'K7M2Q1', expires_at: Date.now() + 600_000, hub: null, qr: `http://203.0.113.7:47080/?code=ABCDEFGHJK&h=lighthouse.example.com&p=47443&fp=${'ab12'.repeat(16)}`, app_link: null, downloads: [] } }))
  await p.route('**/client/codes/*', (r) => r.fulfill({ json: { open: true, taken: [], places: 1 } }))
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    if (screen === 'phone') {
      await backToList(p)
      await p.locator('.user-panel-me').tap()
      await p.locator('.profile-dock button').tap()
      await p.locator('.settings-phone-row', { hasText: /^Devices$/ }).tap()
    } else {
      await p.locator('.user-audio').getByRole('button', { name: 'Open settings' }).click()
      await p.locator('.settings-nav-item', { hasText: /^Devices$/ }).click()
    }
    await p.setViewportSize(UPRIGHT)
    await press(p.locator('.settings-layer.phone').getByRole('button', { name: 'Add a device' }))
    await press(over.getByRole('button', { name: 'Make a code' }))
    await over.getByText('K7M 2Q1', { exact: true }).waitFor()
    await atRest(p)
    await down(over)
    await press(over.getByRole('button', { name: 'Advanced setup' }))
    await expect.poll(async () => (await read()).titles).toHaveLength(2)
    await atRest(p)
    await down(over.last())
    await p.waitForTimeout(200)
    const { tops } = await read()
    expect(Math.min(...tops)).toBeGreaterThan(20)
    await p.setViewportSize(there)
    await over.first().waitFor({ state: 'detached' })
    await p.waitForTimeout(200)
    for (const size of back) { await p.setViewportSize(size); await p.waitForTimeout(200) }
    await expect.poll(read).toEqual({ tops, titles: ['Add a device', 'Advanced setup'], came: 'none' })
    await atRest(p)
    await press(over.last().getByRole('button', { name: 'Back', exact: true }))
    await expect.poll(async () => (await read()).tops).toEqual([tops[0]])
    await press(over.getByRole('button', { name: 'Advanced setup' }))
    await expect.poll(read).toEqual({ tops: [tops[0], 0], titles: ['Add a device', 'Advanced setup'], came: 'settings-page-in' })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('turning the phone keeps a secret he is writing', async () => {
  const p = await f.page('phone'), over = p.locator('.settings-behind > .behind'), fields = [p.getByLabel('Name', { exact: true }), p.getByLabel('Value', { exact: true })]
  const written = async () => Promise.all(fields.map((one) => one.inputValue()))
  try {
    await f.go(p, '#/settings/secrets')
    await p.getByRole('button', { name: 'Add a secret' }).tap()
    await fields[0]!.fill('HARBOUR_TOKEN')
    await fields[1]!.fill('made-up')
    await p.setViewportSize({ width: 844, height: 390 })
    await over.waitFor({ state: 'detached' })
    expect(await written()).toEqual(['HARBOUR_TOKEN', 'made-up'])
    await p.setViewportSize({ width: 390, height: 844 })
    await over.waitFor()
    expect(await written()).toEqual(['HARBOUR_TOKEN', 'made-up'])
    // Left by a slip, it is there for a while (kept-forms.browser.test.ts).
    await atRest(p)
    await over.getByRole('button', { name: 'Back', exact: true }).tap()
    await over.waitFor({ state: 'detached' })
    await p.getByRole('button', { name: 'Add a secret' }).tap()
    expect(await written()).toEqual(['HARBOUR_TOKEN', 'made-up'])
  } finally { await p.context().close() }
}, 60_000)

// So narrow that it is drawn as a phone's, all of Settings is drawn anew (an iPad's half of the screen, a small window).
test.skipIf(!ready)('making the window narrow and wide again keeps the code he made and the name he typed; leaving the page does not', async () => {
  const p = await f.page('desktop'), over = p.locator('.settings-behind > .behind'), name = p.getByLabel('Device name', { exact: true })
  const code = (n: number) => p.locator('.settings-layer').getByText(`K7M 2Q${n}`, { exact: true }), row = (label: RegExp) => p.locator('.settings-nav-item', { hasText: label })
  let made = 0
  await p.route('**/client/devices/pair', (r) => r.fulfill({ json: { id: `c${++made}`, places: 1, taken: [], code: `K7M2Q${made}`, expires_at: Date.now() + 600_000, hub: null, qr: `http://203.0.113.7:47080/?code=ABCDEFGHJ${made}`, app_link: null, downloads: [] } }))
  await p.route('**/client/codes/*', (r) => r.fulfill({ json: { open: true, taken: [], places: 1 } }))
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.user-audio').getByRole('button', { name: 'Open settings' }).click()
    await row(/^Devices$/).click()
    await p.getByRole('button', { name: 'Make a code' }).click()
    await code(1).waitFor()
    await p.getByRole('button', { name: 'Advanced setup' }).click()
    await name.fill('Kitchen iPad')
    // With room for a computer's rows still, and without.
    for (const width of [720, 390]) {
      await p.setViewportSize({ width, height: 700 })
      await p.locator('.settings-layer.phone').waitFor()
      // (Upright its page lies under that of the name, out of sight.)
      await code(1).waitFor({ state: 'attached' })
      if (width === 390) await over.last().getByRole('heading', { name: 'Advanced setup' }).waitFor()
      expect(await name.inputValue()).toBe('Kitchen iPad')
    }
    await p.setViewportSize({ width: 1280, height: 800 })
    await row(/^Devices$/).waitFor()
    await code(1).waitFor()
    expect(await name.inputValue()).toBe('Kitchen iPad')
    expect(made).toBe(1)
    await row(/^Privacy$/).click()
    await row(/^Devices$/).click()
    await p.getByRole('button', { name: 'Make a code' }).waitFor()
    expect(await code(1).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
