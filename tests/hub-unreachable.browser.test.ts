// "Can't reach the hub" at launch (HubUnreachable.tsx, retry.ts), in the picture of the first screens: the line from this
// device to the V is open and the others are out of sight. The ring round this device counts down to the next try on the
// same clock that makes the try, and turns while a try is out. When the hub answers, line and ring close in green while the
// card fades into the app drawn under it. What is wrong, where that is known, has its mark where it is: on this device or
// on the V. With reduced motion the card is gone at once and the ring steps.
// FOLD_SHOTS takes the stills, both themes, desktop and phone.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, iosApp, ready, startFold, still, stills, type Fold, type Size } from './fold-kit.ts'
import { withNetwork } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (ready) f = await startFold()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

// Each of them has a network, also where the computer they are tested on has none: else the page says that first.
const page = async (...of: Parameters<Fold['page']>) => { const p = await f.page(...of); await withNetwork(p); return p }
const STATUS = '**/client/auth/status', HUB = '**/client/**'
// A page whose hub does not answer: every status check fails at once, and each is counted.
async function unreachable(size: Size = 'desktop', storage: Record<string, string> = {}) {
  const p = await page(size, storage)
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
  const { p } = await unreachable({ width: 320, height: 568 })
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
  // Opened at localhost, on the hub's own computer: what to look at there.
  expect(await p.locator('.hub-unreachable .login-head > p').first().textContent()).toBe('Check that Vocorum is running on this computer. It tries again by itself.')
  // The one way on from here, so the green button.
  const again = p.getByRole('button', { name: 'Try again' })
  expect(await again.getAttribute('class')).toBe('button success wide')
  // It counts whole seconds down from 5, the ring round this device and the line under the words alike.
  await expect.poll(() => seconds(p)).toBe(5)
  const from = tries.length
  // (A loaded machine may show the test fewer of the seconds than there were: it waits for "at most".)
  await expect.poll(() => seconds(p), { timeout: 6_000, interval: 100 }).toBeLessThanOrEqual(3)
  // The ring is as long as the seconds left: a fifth gone for each one (stepped, with reduced motion).
  const drawn = await p.locator('.hub-unreachable').evaluate((card) => {
    const line = card.querySelector('.stage-ring .left')!
    return { left: Number(/in (\d) s/.exec(card.querySelector('.retry-status')!.textContent!)![1]), offset: parseFloat(getComputedStyle(line).strokeDashoffset), animation: getComputedStyle(line).animationName }
  })
  expect([Math.round(drawn.offset), drawn.animation]).toEqual([Math.round(100 * (1 - drawn.left / 5)), 'none'])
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

test.skipIf(!behaviour)('a try that is out turns the ring; when the hub answers line and ring close in green and the card fades into the app under it, in under a second', async () => {
  const { p } = await unreachable()
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  // With motion, each second's stretch of the ring is drawn as it passes.
  await expect.poll(() => p.locator('.stage-ring .left').evaluate((c) => getComputedStyle(c).animationName)).toBe('stage-left')
  // The next try is held: the ring turns and the line says so.
  const release = await hold(p)
  await p.getByRole('button', { name: 'Try again' }).click()
  await p.locator('.stage[data-tries="now"]').waitFor()
  expect(await status(p)).toBe('Trying now')
  expect(await p.evaluate(() => { const css = (s: string) => getComputedStyle(document.querySelector(s)!); return [css('.stage-ring').animationName, css('.stage-ring .arc').opacity, document.querySelectorAll('.stage-ring .left').length] })).toEqual(['send-turn', '1', 0])
  // What the page shows from the answer on: the card's layer, closed, over the app, then nothing of it. How long it takes is
  // read from its own move.
  type Seen = { back: boolean; tick: boolean; app: boolean; words: string | null; takes: number }
  await p.evaluate(() => {
    const seen: Seen[] = ((window as unknown as { seen: unknown }).seen = [])
    const note = () => {
      const layer = document.querySelector('.hub-unreachable')
      seen.push({ back: Boolean(layer?.hasAttribute('data-gone')), tick: Boolean(layer?.querySelector('.stage[data-state="added"] .tick')), app: Boolean(document.querySelector('.sidebar')), words: layer?.querySelector('h1:not(.first-name *)')?.textContent ?? null, takes: Number(layer?.getAnimations()[0]?.effect!.getComputedTiming().endTime ?? 0) })
    }
    new MutationObserver(note).observe(document.getElementById('root')!, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'data-gone', 'data-state'] })
  })
  release()
  await p.locator('.sidebar .channel').first().waitFor()
  await p.locator('.hub-unreachable').waitFor({ state: 'detached' })
  const seen = await p.evaluate(() => (window as unknown as { seen: Seen[] }).seen)
  const withTick = seen.filter((s) => s.back && s.tick && s.app)
  expect(withTick.length).toBeGreaterThan(0)
  expect(withTick[0]!.words).toBe('Connected')
  // From the tick to the card gone: well under a second, and long enough to be seen.
  expect(withTick[0]!.takes).toBeLessThan(900)
  expect(withTick[0]!.takes).toBeGreaterThan(300)
  expect(seen.at(-1)!.words).toBe(null)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('reduced motion: when the hub answers the card is gone at once', async () => {
  const { p } = await unreachable('phone')
  // How long its going is, in ms, read as it begins. By the clock one frame of a busy computer can be longer than the whole fade.
  await p.evaluate(() => {
    const w = window as unknown as { lasts?: number[] }
    new MutationObserver(() => {
      w.lasts ??= document.querySelector('.hub-unreachable[data-gone]')?.getAnimations().map((a) => Math.round(Number(a.effect!.getComputedTiming().endTime)))
    }).observe(document.getElementById('root')!, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-gone'] })
  })
  await p.unroute(STATUS)
  await p.getByRole('button', { name: 'Try again' }).tap()
  await p.locator('.sidebar').first().waitFor({ state: 'attached' })
  await p.locator('.hub-unreachable').waitFor({ state: 'detached' })
  expect(await p.evaluate(() => (window as unknown as { lasts?: number[] }).lasts)).toEqual([0])
  await p.context().close()
}, 60_000)

// Where it stands in the picture (first/Stage.tsx), as drawn: which of the ways are dimmed, what this device wears, what the V does.
const drawn = (stage: Element) => {
  const css = (s: string) => getComputedStyle(stage.querySelector(s)!)
  const path = (s: string) => stage.querySelector(`${s} path`)?.getAttribute('d') ?? null
  return {
    others: [...new Set([...stage.querySelectorAll('.stage-way:not(.own)')].map((way) => getComputedStyle(way).opacity))],
    open: css('.own .stage-dashes').opacity === '1' && css('.own .stage-whole').opacity === '0', own: path('.own .stage-sign'), hub: path('.stage-hub'), dark: getComputedStyle(stage.querySelector('.v-ground')!, '::after').opacity === '1', glow: css('.stage-glow').opacity,
  }
}
const picture = (p: Page) => p.locator('.stage').evaluate(drawn)
const NOTHING = "Can't reach the hub. Check the connection and try again."
const WHY = { 'x-vocorum-app': 'no-connection' }
test.skipIf(!behaviour)('the picture says where it is: on this device, at the hub, or only that nothing answers', async () => {
  const seen: Record<string, Awaited<ReturnType<typeof picture>>> = {}
  for (const [name, title, answer] of [
    ['away', "Can't reach the hub", { status: 502, headers: WHY, json: { error: NOTHING } }],
    ['silent', "Can't reach the hub", { status: 502, headers: { ...WHY, 'x-vocorum-why': 'silent' }, json: { error: NOTHING } }],
    ['offline', 'No internet', { status: 502, headers: { ...WHY, 'x-vocorum-why': 'offline' }, json: { error: NOTHING } }],
    ['tailscale', 'Tailscale is off on this device', { status: 502, headers: { ...WHY, 'x-vocorum-why': 'off-tailnet' }, json: { error: NOTHING } }],
    ['locked', 'Unlock this device', { status: 502, json: { error: 'x', reason: 'key-locked' } }],
    ['certificate', 'Your hub’s certificate has changed', { status: 502, json: { error: 'x', reason: 'certificate' } }],
  ] as const) {
    const p = await page('phone', {}, { ios: true })
    // A phone knows its hub by name: at localhost it would be the hub's own computer.
    await iosApp(p.context(), 'https://hub.example.test', 'phone')
    await p.route(HUB, (r) => r.fulfill(answer))
    await p.goto(`${f.origin}/`)
    const card = p.locator('.hub-unreachable')
    await card.getByRole('heading', { name: title }).waitFor()
    // Nothing but the title where the title says all, and never what was not asked: the hub is not out of reach then.
    expect(await card.innerText(), name).toMatch(title === "Can't reach the hub" ? /Check this device is on your network/ : /^(?![^]*on your network)/)
    seen[name] = await picture(p)
    await p.context().close()
  }
  // The rest is out of sight only where nothing of it can be seen from here.
  expect(seen['away']).toMatchObject({ others: ['0.3'], open: true, hub: null, dark: false })
  expect(seen['silent']).toEqual(seen['away'])
  for (const name of ['offline', 'tailscale', 'locked']) {
    expect(seen[name], name).toMatchObject({ others: ['1'], open: true, hub: null, dark: false })
    expect(seen[name]!.own, name).not.toBe(seen['away']!.own)
  }
  expect(seen['offline']!.own).toBe(seen['tailscale']!.own)
  expect(seen['certificate']).toMatchObject({ others: ['0.3'], open: true, own: seen['away']!.own, dark: false })
  expect(seen['certificate']!.hub).toBe(seen['offline']!.own)
}, 90_000)

test.skipIf(!behaviour)('a hub that refuses for more than some seconds has stopped: its V is dark, until it answers', async () => {
  const p = await page('phone')
  let away = true
  await p.clock.install()
  await p.route(HUB, (r) => (away ? r.fulfill({ status: 502, headers: { ...WHY, 'x-vocorum-why': 'refused' }, json: { error: NOTHING } }) : r.fallback()))
  await p.goto(`${f.origin}/`)
  const title = p.locator('.hub-unreachable .login-head h1')
  await expect.poll(() => title.textContent().catch(() => null)).toBe("Can't reach the hub")
  // One that starts again refuses for a moment too.
  await p.clock.runFor(5500)
  await expect.poll(() => status(p)).toMatch(/in \d s/)
  expect(await title.textContent()).toBe("Can't reach the hub")
  expect((await picture(p)).dark).toBe(false)
  await p.clock.runFor(5500)
  await expect.poll(() => title.textContent()).toBe('Vocorum stopped on this computer')
  await expect.poll(() => picture(p)).toMatchObject({ others: ['0.3'], open: true, dark: true, glow: '0' })
  expect((await picture(p)).hub).not.toBeNull()
  // It answers, and what he has there is still on its way: nothing is said of it that is not so, and nothing leaps.
  let send = () => {}
  const held = new Promise<void>((done) => (send = done))
  await p.route('**/client/state*', async (r) => { await held; await r.fallback() })
  away = false
  const heard = p.waitForResponse((r) => r.url().endsWith('/client/auth/status') && r.ok())
  await p.getByRole('button', { name: 'Try again' }).tap()
  await heard
  await p.clock.runFor(300)
  expect(await title.textContent()).toBe('Vocorum stopped on this computer')
  expect((await picture(p)).dark).toBe(true)
  // The card is there for a moment only then: the page itself keeps what it shows, until it is gone.
  await p.evaluate(`new MutationObserver(() => { const card = document.querySelector('.hub-unreachable'); if (card?.querySelector('h1').textContent === 'Connected') window.last = (${drawn})(card.querySelector('.stage')) }).observe(document.getElementById('root'), { childList: true, subtree: true, characterData: true, attributes: true })`)
  send()
  await p.locator('.hub-unreachable').waitFor({ state: 'detached' })
  // Its V is lit as the tick comes, and no mark says any more that it stopped.
  expect(await p.evaluate(() => (window as unknown as { last?: unknown }).last)).toMatchObject({ dark: false, hub: null })
  await p.locator('.sidebar').first().waitFor({ state: 'attached' })
  await p.context().close()
}, 60_000)

// Who draws the card has nothing to say of it any more once the hub answers. It goes with what he read last: another line
// under "Connected" would be about something else, and longer or shorter, so that all moves.
test.skipIf(!behaviour)('whatever it said last stands under "Connected" until the card is gone, and nothing on it moves', async () => {
  const no = (error: string, more = {}) => ({ status: 502, json: { error, ...more } }), why = (word: string) => ({ ...no(NOTHING), headers: { ...WHY, 'x-vocorum-why': word } })
  for (const [name, title, answer] of [
    ['an account that is refused', 'Tailscale account not allowed', { status: 403, json: { error: 'Forbidden: this device is not on an allowed Tailscale account' } }],
    ['a locked key', 'Unlock this device', no('x', { reason: 'key-locked' })],
    ['another certificate', 'Your hub’s certificate has changed', no('x', { reason: 'certificate' })],
    ['a reason of its own', "Can't reach the hub", no('The hub is on its way to another computer. It takes some minutes, and nothing is lost of what you wrote.')],
    ['no network', 'No internet', why('offline')],
    ['no answer', "Can't reach the hub", { ...no(NOTHING), headers: WHY }],
  ] as const) {
    const p = await page({ width: 320, height: 640 }, {}, { touch: true, ios: true })
    await iosApp(p.context(), 'https://hub.example.test', 'phone')
    let away = true
    await p.route(HUB, (r) => (away ? r.fulfill(answer) : r.fallback()))
    await p.goto(`${f.origin}/`)
    await p.locator('.hub-unreachable').getByRole('heading', { name: title }).waitFor()
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await p.evaluate(() => {
      const seen: unknown[] = ((window as unknown as { seen: unknown }).seen = [])
      const look = () => {
        const card = document.querySelector('.hub-unreachable')
        if (!card) return
        const top = (s: string) => Math.round(card.querySelector(s)!.getBoundingClientRect().top)
        seen.push({
          title: card.querySelector('.login-head h1')!.textContent,
          says: { words: [...card.querySelectorAll('.login-head > p:not(.retry-status)')].map((el) => el.textContent), rows: [...card.querySelectorAll('.first-row')].map((el) => el.textContent), at: [top('.v-tile'), top('.retry-status'), top('.button')] },
        })
      }
      look()
      new MutationObserver(look).observe(document.getElementById('root')!, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-gone'] })
    })
    away = false
    await p.getByRole('button', { name: 'Try again' }).tap()
    await p.locator('.hub-unreachable').waitFor({ state: 'detached' })
    const seen = await p.evaluate(() => (window as unknown as { seen: Array<{ title: string; says: unknown }> }).seen)
    const back = seen.filter((s) => s.title === 'Connected'), last = seen.findLast((s) => s.title === title)!
    expect(back.length, name).toBeGreaterThan(0)
    for (const { says } of back) expect(says, name).toEqual(last.says)
    await p.context().close()
  }
}, 120_000)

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
      await p.locator('.stage[data-tries="now"]').waitFor()
      await still(p, `hub-card-trying-${size}-${theme}`)
      // The hub answers: the tick, held at the moment before the layer starts to fade, then half faded.
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await p.addStyleTag({ content: '.hub-unreachable[data-gone] { animation-play-state: paused !important; }' })
      release()
      await p.locator('.hub-unreachable[data-gone] .tick').waitFor({ state: 'attached' })
      await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
      await still(p, `hub-card-back-${size}-${theme}`)
      await p.addStyleTag({ content: '.hub-unreachable[data-gone] { animation: none !important; opacity: 0.45; }' })
      await still(p, `hub-card-fading-${size}-${theme}`)
      await p.context().close()
    }, 90_000)

test.skipIf(!behaviour)('a hub that answers, and refuses the Tailscale account of this device, is not said to be out of reach', async () => {
  for (const [error, title, way] of [
    ['Forbidden: this Tailscale account belongs to someone else', 'Another person’s Tailscale account', 'Sign in to Tailscale with your own account.'],
    ['Forbidden: this device is not on an allowed Tailscale account', 'Tailscale account not allowed', 'or ask the owner to share the hub.'],
  ] as const) {
    const p = await page('phone')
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
