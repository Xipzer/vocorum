// A page on which nothing stands moves to a newer build under his eyes, once the app says that its hub is there (web/src/fresh.ts,
// bare.ts). It looks every five seconds and waits for up to half a minute of them: here the page's clock is turned on by hand.
// Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides). Both engines (FOLD_ENGINE=webkit).
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFresh, type Fresh, type InApp } from './fresh-kit.ts'

let demo: Fresh['demo'], inApp: Fresh['inApp'], stop: Fresh['stop']
beforeAll(async () => { if (ready) ({ demo, inApp, stop } = await startFresh()) }, 90_000)
afterAll(() => stop?.())

// In steps shorter than its looks: two of them too far apart do not count.
async function pass({ page }: InApp, ms: number) {
  for (let gone = 0; gone < ms; gone += 2_500) await page.clock.fastForward(2_500)
}
/** The page moves within this long, by its own clock, and the next one is there. */
async function moves(app: InApp, ms: number) {
  const applied = () => app.applied().catch(() => 0), was = app.loads()
  for (let gone = 0; gone < ms && app.loads() === was && !await applied(); gone += 2_500) await pass(app, 2_500).catch(() => {})
  await expect.poll(app.loads, { timeout: 10_000 }).toBe(was + 1)
  await expect.poll(applied).toBe(1)
}

test.skipIf(!ready)('an app whose start never comes to stand moves to the new build while he looks at it, and one that stands does not', async () => {
  const app = await inApp('fresh-caught', ['resumed', 'ui-caught'], { computer: true, clock: true })
  const { page } = app
  try {
    // It stands: nothing moves under him.
    await pass(app, 27_500)
    expect(await app.applied()).toBe(0)
    // It fails once the rest of the hub's answers are there.
    await page.route('**/client/auth/status**', (route) => void setTimeout(() => void route.abort('failed').catch(() => {}), 1_500))
    // As the start that was caught for real: one message waits for him, and that is said though nothing is there to say it.
    await page.evaluate(() => localStorage.setItem('send:hold', '1'))
    await page.context().setOffline(true)
    const box = page.locator('.composer textarea').first()
    await box.fill('This one waits')
    await box.press('Enter')
    await page.waitForFunction(() => Object.keys(localStorage).some((key) => key.startsWith('outbox:send:') && JSON.parse(localStorage.getItem(key)!).held))
    await page.context().setOffline(false)
    await page.evaluate(async () => { for (const { name } of await indexedDB.databases()) indexedDB.deleteDatabase(name!) })
    await page.reload()
    await page.locator('.hub-unreachable').waitFor({ timeout: 15_000 })
    // The app says that the hub is off or slow: it waits.
    await pass(app, 27_500)
    expect(await app.applied()).toBe(0)
    await page.evaluate(() => sessionStorage.setItem('test:caught', 'yes'))
    await moves(app, 40_000)
  } finally { await app.ctx.close() }
}, 120_000)

// To the channel of which nothing comes (`mute`): outlines alone, with the list beside it on a computer.
async function grey({ page }: InApp) {
  await page.evaluate((id) => { location.hash = `#/c/${id}` }, demo.thread.parentId!)
  await page.locator('.messages .history-skeleton[aria-label="Loading messages"]').waitFor()
  await page.evaluate(() => sessionStorage.setItem('test:caught', 'yes'))
}

for (const computer of [false, true]) test.skipIf(!ready)(`a chat that stays outlines long after a good start is caught too, on a ${computer ? 'computer' : 'phone'}`, async () => {
  const app = await inApp(`fresh-grey-${computer}`, ['resumed', 'ui-caught'], { computer, mute: true, clock: true })
  try {
    // Longer than any look at the start.
    await pass(app, 27_500)
    await grey(app)
    await pass(app, 10_000)
    expect(await app.applied()).toBe(0)
    await moves(app, 30_000)
  } finally { await app.ctx.close() }
}, 120_000)

test.skipIf(!ready)('a chat of outlines does not move the page from under him while the app calls the hub slow, he is at work in it, or another part of it is in use', async () => {
  const app = await inApp('fresh-grey-stays', ['resumed', 'ui-caught'], { computer: true, mute: true, clock: true })
  const { page } = app
  try {
    await grey(app)
    await page.evaluate(() => sessionStorage.setItem('test:caught', 'no'))
    await pass(app, 30_000)
    expect(await app.applied()).toBe(0)
    await page.evaluate(() => sessionStorage.setItem('test:caught', 'yes'))
    // He goes through the list beside it. A turn of the wheel is there only a moment after it was sent, and the clock waits for it.
    const heard = await page.evaluateHandle(() => {
      const seen = { wheels: 0 }
      window.addEventListener('wheel', () => { seen.wheels++ }, { capture: true, passive: true })
      return seen
    })
    for (let i = 0; i < 12; i++) {
      await page.mouse.wheel(0, 10)
      await expect.poll(() => heard.evaluate((seen) => seen.wheels)).toBeGreaterThan(i)
      await pass(app, 2_500)
    }
    expect(await app.applied()).toBe(0)
    // He reads in a panel.
    await page.getByRole('button', { name: 'Members', exact: true }).click()
    await page.locator('.side-panel').waitFor()
    await pass(app, 30_000)
    expect(await app.applied()).toBe(0)
    await page.keyboard.press('Escape')
    await moves(app, 40_000)
  } finally { await app.ctx.close() }
}, 120_000)
