// "Can't reach the hub" at launch (HubUnreachable.tsx, retry.ts): the centred card with a ring that
// counts down to the next try on the same clock that makes the try, turns while a try is out, and
// when the hub answers completes into a tick while the card fades into the app drawn under it.
// Try again is a plain button. With reduced motion the card is gone at once and the ring steps.
// FOLD_SHOTS takes the stills, both themes, desktop and phone.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (ready) f = await startFold()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const STATUS = '**/client/auth/status'
// A page whose hub does not answer: every status check fails at once, and each is counted.
async function unreachable(size: 'desktop' | 'phone' = 'desktop', storage: Record<string, string> = {}) {
  const p = await f.page(size, storage)
  const tries: number[] = []
  await p.route(STATUS, (r) => { tries.push(Date.now()); return r.abort() })
  await p.goto(`${f.origin}/`)
  await p.getByRole('heading', { name: "Can't reach the hub" }).waitFor()
  return { p, tries }
}
// A try that waits until released, then reaches the hub (through the kit's own routes, if any).
async function hold(p: Page) {
  let release = () => {}
  const held = new Promise<void>((done) => (release = done))
  await p.unroute(STATUS)
  await p.route(STATUS, async (r) => { await held; await r.fallback() })
  return () => release()
}
const status = (p: Page) => p.locator('.retry-status').textContent()
const seconds = async (p: Page) => Number(/in (\d) s/.exec((await status(p)) ?? '')?.[1] ?? NaN)

test.skipIf(!behaviour)('on a phone the words wrap in even lines, not with one word alone on the last', async () => {
  const { p } = await unreachable('phone')
  const lines = await p.locator('.hub-unreachable .login-head > p').first().evaluate((words) => {
    const range = document.createRange()
    range.selectNodeContents(words)
    return [...range.getClientRects()].map((r) => r.width)
  })
  expect(lines.length).toBe(2)
  expect(Math.min(...lines) / Math.max(...lines)).toBeGreaterThan(0.6)
})

test.skipIf(!behaviour)('the ring counts down on the clock that makes the try: a try goes out when it reaches the end, and at no other time', async () => {
  const { p, tries } = await unreachable()
  // Opened at localhost, on the hub's own computer: what to look at there. Try again is a plain button (not green, not the accent).
  expect(await p.locator('.hub-unreachable .login-head > p').first().textContent()).toBe('Check that Vocorum is running on this computer. It tries again by itself.')
  const again = p.getByRole('button', { name: 'Try again' })
  expect(await again.getAttribute('class')).toBe('button wide')
  // It counts whole seconds down from 5, the ring's number and the line under the words alike.
  await expect.poll(() => seconds(p)).toBe(5)
  expect(await p.locator('.retry-ring .num').textContent()).toBe('5')
  const from = tries.length
  // (A loaded machine may show the test fewer of the seconds than there were: it waits for "at most".)
  await expect.poll(() => seconds(p), { timeout: 6_000, interval: 100 }).toBeLessThanOrEqual(3)
  // The ring's number is the line's, and the ring's line is as long as the seconds left: a fifth
  // gone for each one (stepped, with reduced motion).
  const drawn = await p.locator('.hub-unreachable').evaluate((card) => {
    const line = card.querySelector('.retry-ring .left')!
    return { said: card.querySelector('.retry-status')!.textContent, num: Number(card.querySelector('.retry-ring .num')!.textContent), offset: parseFloat(getComputedStyle(line).strokeDashoffset), animation: getComputedStyle(line).animationName }
  })
  expect(drawn.said).toBe(`Trying again in ${drawn.num} s`)
  expect([Math.round(drawn.offset), drawn.animation]).toEqual([Math.round(100 * (1 - drawn.num / 5)), 'none'])
  // No try went out while it counted; one does when the count is out, and it starts again from 5.
  expect(tries.length).toBe(from)
  await expect.poll(() => tries.length, { timeout: 6_000, interval: 100 }).toBe(from + 1)
  await expect.poll(() => seconds(p), { interval: 50 }).toBeGreaterThanOrEqual(4)
  // Try again asks at once and the count starts over.
  await expect.poll(() => seconds(p), { timeout: 6_000, interval: 100 }).toBeLessThanOrEqual(3)
  await again.click()
  await expect.poll(() => tries.length).toBe(from + 2)
  await expect.poll(() => seconds(p), { interval: 50 }).toBeGreaterThanOrEqual(4)
  // The seconds are not read out one by one.
  expect(await p.locator('.retry-status').getAttribute('aria-hidden')).toBe('true')
  await p.context().close()
}, 60_000)

// A time sync that sets the wall clock forward is not the seconds gone by (clock-step.test.ts).
test.skipIf(!behaviour)('the ring keeps counting and no try goes out early when the wall clock is set forward', async () => {
  const { p, tries } = await unreachable()
  await expect.poll(() => seconds(p), { timeout: 8_000, interval: 50 }).toBe(5)
  const from = tries.length
  await p.evaluate(() => {
    const real = Date.now
    Date.now = () => real.call(Date) + 10_000
  })
  await p.waitForTimeout(1500)
  expect(tries.length).toBe(from)
  expect(await seconds(p)).toBeGreaterThanOrEqual(2)
  await expect.poll(() => tries.length, { timeout: 6_000, interval: 100 }).toBe(from + 1)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a try that is out turns the ring; when the hub answers the ring completes into a tick and the card fades into the app under it, in under a second', async () => {
  const { p } = await unreachable()
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  // With motion, each second's stretch of the ring is drawn as it passes.
  await expect.poll(() => p.locator('.retry-ring .left').evaluate((c) => getComputedStyle(c).animationName)).toBe('retry-drain')
  // The next try is held: the ring turns and the line says so.
  const release = await hold(p)
  await p.getByRole('button', { name: 'Try again' }).click()
  await p.locator('.retry-ring.trying .turn').waitFor()
  expect(await status(p)).toBe('Trying now')
  expect(await p.locator('.retry-ring .num').count()).toBe(0)
  // What the page shows from the answer on: the card's layer with its tick over the app, then nothing of it.
  type Seen = { at: number; back: boolean; tick: boolean; app: boolean; words: string | null }
  await p.evaluate(() => {
    const seen: Array<{ at: number; back: boolean; tick: boolean; app: boolean; words: string | null }> = ((window as unknown as { seen: unknown }).seen = [])
    const note = () => {
      const layer = document.querySelector('.hub-unreachable')
      seen.push({ at: performance.now(), back: Boolean(layer?.classList.contains('back')), tick: Boolean(layer?.querySelector('.retry-ring.back .tick')), app: Boolean(document.querySelector('.sidebar')), words: layer?.querySelector('.retry-status')?.textContent ?? null })
    }
    new MutationObserver(note).observe(document.getElementById('root')!, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] })
  })
  release()
  await p.locator('.sidebar .channel').first().waitFor()
  await p.locator('.hub-unreachable').waitFor({ state: 'detached' })
  const seen = await p.evaluate(() => (window as unknown as { seen: Seen[] }).seen)
  const withTick = seen.filter((s) => s.back && s.tick && s.app)
  expect(withTick.length).toBeGreaterThan(0)
  expect(withTick[0]!.words).toBe('Connected')
  // From the tick to the card gone: well under a second, and long enough to be seen.
  const gone = seen.find((s) => s.at > withTick[0]!.at && !s.back && s.words === null)!
  expect(gone.at - withTick[0]!.at).toBeLessThan(900)
  expect(gone.at - withTick[0]!.at).toBeGreaterThan(300)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('reduced motion: when the hub answers the card is gone at once', async () => {
  const { p } = await unreachable('phone')
  await p.evaluate(() => {
    const w = window as unknown as { first: number | null; last: number | null }
    w.first = w.last = null
    new MutationObserver(() => {
      if (document.querySelector('.sidebar') && w.first === null) w.first = performance.now()
      if (!document.querySelector('.hub-unreachable') && w.first !== null && w.last === null) w.last = performance.now()
    }).observe(document.getElementById('root')!, { childList: true, subtree: true })
  })
  await p.unroute(STATUS)
  await p.getByRole('button', { name: 'Try again' }).tap()
  await p.locator('.sidebar').first().waitFor({ state: 'attached' })
  await p.locator('.hub-unreachable').waitFor({ state: 'detached' })
  const took = await p.evaluate(() => { const w = window as unknown as { first: number; last: number }; return w.last - w.first })
  expect(took).toBeLessThan(100)
  await p.context().close()
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const)
  for (const size of ['desktop', 'phone'] as const)
    test.skipIf(!stills)(`stills: can't reach the hub, ${size}, ${theme}`, async () => {
      const { p } = await unreachable(size, theme === 'dark' ? { theme: 'dark' } : {})
      // Counting: taken at 3 s left, whenever the still is shot.
      if (await p.locator('.retry-status').count()) await expect.poll(() => seconds(p), { timeout: 5_000, interval: 50 }).toBe(3)
      await still(p, `hub-card-${size}-${theme}`)
      if (!(await p.locator('.retry-status').count())) return void (await p.context().close())
      // A try that is out.
      const release = await hold(p)
      await p.getByRole('button', { name: 'Try again' }).click()
      await p.locator('.retry-ring.trying').waitFor()
      await still(p, `hub-card-trying-${size}-${theme}`)
      // The hub answers: the tick, held at the moment before the layer starts to fade, then half faded.
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await p.addStyleTag({ content: '.hub-unreachable.back { animation-play-state: paused !important; }' })
      release()
      await p.locator('.hub-unreachable.back .tick').waitFor()
      await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
      await still(p, `hub-card-back-${size}-${theme}`)
      await p.addStyleTag({ content: '.hub-unreachable.back { animation: none !important; opacity: 0.45; }' })
      await still(p, `hub-card-fading-${size}-${theme}`)
      await p.context().close()
    }, 90_000)

test.skipIf(!behaviour)('a hub that answers, and refuses the Tailscale account of this device, is not said to be out of reach', async () => {
  for (const [error, title, way] of [
    ['Forbidden: this Tailscale account belongs to someone else', 'Another person’s Tailscale account', 'Sign in to Tailscale with your own account.'],
    ['Forbidden: this device is not on an allowed Tailscale account', 'Tailscale account not allowed', 'or ask the owner to share the hub.'],
  ] as const) {
    const p = await f.page('phone')
    const refuse = (r: Parameters<Parameters<Page['route']>[1]>[0]) => r.fulfill({ status: 403, json: { error } })
    await p.route('**/client/state*', refuse)
    await p.goto(`${f.origin}/`)
    const card = p.locator('.hub-unreachable')
    await card.getByRole('heading', { name: title }).waitFor()
    expect(await card.innerText()).toContain(way)
    expect(await card.innerText()).not.toMatch(/can't reach|forbidden/i)
    // Once he is on his own account it opens by itself.
    await p.unroute('**/client/state*')
    await p.locator('.sidebar').first().waitFor({ state: 'attached' })
    await p.context().close()
  }
}, 60_000)
