// Small desktop motions, each a state change and each on transform or opacity only: a fold's chevron
// turns as Discord's does, the jumped-to message lets its tint go, a picture fades in when it has
// loaded, the rail's pill grows, and a selection tick draws in. With reduced motion none of them move.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, type TestDevice, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let demo: Awaited<ReturnType<typeof startDemoBot>>
let owner: TestDevice
let browser: Browser

async function open(hash: string, still = false): Promise<Page> {
  const c = await browser.newContext({ viewport: { width: 1584, height: 991 }, reducedMotion: still ? 'reduce' : 'no-preference', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = owner.cookie!.indexOf('=')
  await c.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const p = await c.newPage()
  p.setDefaultTimeout(8000)
  await p.goto(`${owner.origin}/${hash}`)
  await p.locator('.sidebar .channel', { hasText: 'kimaki' }).first().waitFor()
  return p
}

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] })
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] })
  await t.hub.start()
  owner = await pairedDevice(t.hub)
  demo = await startDemoBot(t.hub)
  browser = await chromium.launch({ executablePath: chrome })
}, 60_000)

afterAll(async () => {
  await browser?.close()
  await demo?.stop()
  await t?.cleanup()
})

// What moves on an element (or its ::before) right now: the animated properties and their length in ms.
const moving = (p: Page, selector: string, pseudo?: string) =>
  p.locator(selector).first().evaluate((el, pseudo) =>
    el.getAnimations({ subtree: false }).concat(pseudo ? document.getAnimations().filter((a) => (a.effect as KeyframeEffect).target === el && (a.effect as KeyframeEffect).pseudoElement === pseudo) : [])
      .map((a) => ({ props: [...new Set((a.effect as KeyframeEffect).getKeyframes().flatMap((k) => Object.keys(k).filter((key) => !['offset', 'easing', 'composite', 'computedOffset'].includes(key))))].sort(), ms: Number(a.effect!.getComputedTiming().duration), delay: Number(a.effect!.getComputedTiming().delay) })), pseudo)
const settled = (p: Page, selector: string) => p.locator(selector).first().evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => undefined))

test.skipIf(!ready)("a category's chevron turns over 100 ms when it folds, and the rail's pill grows by scale", async () => {
  await t.hub.store.addGuild('Friends')
  await t.hub.reload()
  const p = await open(`#/c/${demo.kimaki.id}`)
  const chevron = '.sidebar .category-name:not(.static) svg'
  const angle = () => p.locator(chevron).first().evaluate((el) => { const m = new DOMMatrix(getComputedStyle(el).transform); return Math.round((Math.atan2(m.b, m.a) * 180) / Math.PI) })
  expect(await angle()).toBe(0)
  await p.locator('.sidebar .category-name:not(.static)').first().click()
  expect(await moving(p, chevron)).toEqual([{ props: ['transform'], ms: 100, delay: 0 }])
  await settled(p, chevron)
  expect(await angle()).toBe(-90)
  await p.locator('.sidebar .category-name:not(.static)').first().click()
  await settled(p, chevron)
  expect(await angle()).toBe(0)

  // The pill: 4px caps that only move and a middle that is scaled, so it is 0, 8, 20 or 40px
  // tall with round ends at every height, and only transforms change.
  // By its label: a hovered item hands its title to the tooltip.
  const pill = (name: string) => p.locator(`.rail-item[aria-label="${name}"] .rail-pip`)
  const shown = async (name: string) => {
    const el = pill(name)
    await el.evaluate((e) => Promise.all(e.getAnimations({ subtree: true }).map((a) => a.finished)))
    return el.evaluate((e) => {
      const m = (style: CSSStyleDeclaration) => new DOMMatrix(style.transform)
      const [whole, top, end, middle] = [m(getComputedStyle(e)), m(getComputedStyle(e, '::before')), m(getComputedStyle(e, '::after')), m(getComputedStyle(e.firstElementChild!))]
      // From the top cap's top (16px down, moved) to the bottom cap's end (24px down, moved), if the pill is there at all.
      const tall = whole.d === 0 ? 0 : 24 + end.f - (16 + top.f)
      return { tall, middle: Math.round(middle.d * 32), caps: [top.a, top.d, end.a, end.d], radius: [getComputedStyle(e, '::before').borderTopRightRadius, getComputedStyle(e, '::after').borderBottomRightRadius] }
    })
  }
  const round = { caps: [1, 1, 1, 1], radius: ['4px', '4px'] }
  const home = await p.locator('.rail-item.active').getAttribute('aria-label')
  expect(await shown(home!)).toEqual({ tall: 40, middle: 32, ...round })
  expect((await shown('Friends')).tall).toBe(0)
  await p.locator('.rail-item[aria-label="Friends"]').hover()
  expect(await pill('Friends').evaluate((e) => [...new Set(e.getAnimations({ subtree: true }).map((a) => `${(a as CSSTransition).transitionProperty} ${a.effect!.getComputedTiming().duration}`))])).toEqual(['transform 200'])
  expect(await shown('Friends')).toEqual({ tall: 20, middle: 12, ...round })
  // It goes in half the time it came (Discord's: about 200 ms in, 100 ms out).
  await p.mouse.move(700, 500)
  expect(await pill('Friends').evaluate((e) => [...new Set(e.getAnimations({ subtree: true }).map((a) => `${(a as CSSTransition).transitionProperty} ${a.effect!.getComputedTiming().duration}`))])).toEqual(['transform 100'])
  // An unread server's nub: the two caps alone, 8px, as round as the 40px pill's ends.
  await pill('Friends').evaluate((e) => e.closest('.rail-item')!.classList.add('unread'))
  expect(await shown('Friends')).toEqual({ tall: 8, middle: 0, ...round })
  await p.context().close()

  // Reduced motion: the same states, with nothing in between.
  const still = await open(`#/c/${demo.kimaki.id}`, true)
  await still.locator('.sidebar .category-name:not(.static)').first().click()
  expect((await moving(still, chevron)).filter((m) => m.ms >= 1)).toEqual([])
  await still.locator('.rail-item[aria-label="Friends"]').hover()
  expect(await still.locator('.rail-item[aria-label="Friends"] .rail-pip').evaluate((e) => e.getAnimations({ subtree: true }).filter((a) => Number(a.effect!.getComputedTiming().duration) >= 1).length)).toBe(0)
  await still.context().close()
}, 60_000)

test.skipIf(!ready)('the jumped-to message keeps its tint, then fades it out on a layer of its own', async () => {
  const asked = await demo.website.send('zz-motion which colour for the cover?')
  for (let i = 0; i < 30; i++) await demo.website.send(`zz-motion filler ${i}`)
  const answer = await asked.reply('zz-motion blue')
  const p = await open(`#/c/${demo.website.id}`)
  await p.locator(`#m-${answer.id} .reply-preview`).click()
  const row = `#m-${asked.id}`
  await p.locator(`${row}.highlight`).waitFor()
  // The tint is the layer behind the words: the row itself has no fill to switch off.
  expect(await p.locator(row).evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el, '::before').backgroundColor !== 'rgba(0, 0, 0, 0)'])).toEqual(['rgba(0, 0, 0, 0)', true])
  expect(await moving(p, row, '::before')).toEqual([{ props: ['opacity'], ms: 1000, delay: 800 }])
  const opacity = () => p.locator(row).evaluate((el) => Number(getComputedStyle(el, '::before').opacity))
  expect(await opacity()).toBe(1)
  await expect.poll(opacity, { timeout: 3000, interval: 50 }).toBeLessThan(0.9)
  expect(await opacity()).toBeGreaterThan(0)
  await p.locator(`${row}:not(.highlight)`).waitFor()
  await p.context().close()

  // Reduced motion: the tint holds, then goes at once.
  const still = await open(`#/c/${demo.website.id}`, true)
  await still.locator(`#m-${answer.id} .reply-preview`).click()
  await still.locator(`${row}.highlight`).waitFor()
  const held = await moving(still, row, '::before')
  expect(held.map((m) => [m.props, m.ms < 1, m.delay])).toEqual([[['opacity'], true, 1800]])
  await still.context().close()
}, 60_000)

test.skipIf(!ready)('a picture fades in once it has loaded, and a selection tick draws in', async () => {
  const png = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))
  const posted = await demo.kimaki.send({ content: 'zz-motion picture', files: [{ name: 'chart.png', attachment: png }] })
  const p = await open(`#/c/${demo.thread.id}`)
  // Hold the picture back so the waiting state can be seen.
  let release = () => {}
  const held = new Promise<void>((done) => (release = done))
  await p.route(/\/attachments\//, async (route) => { await held; await route.continue() })
  await p.goto(`${owner.origin}/#/c/${demo.kimaki.id}`)
  const img = p.locator(`#m-${posted.id} .media-open img`)
  await img.waitFor({ state: 'attached' })
  expect(await img.evaluate((el) => ['loading' in (el as HTMLElement).dataset, getComputedStyle(el).opacity])).toEqual([true, '0'])
  release()
  await expect.poll(() => img.evaluate((el) => 'loading' in (el as HTMLElement).dataset)).toBe(false)
  expect(await img.evaluate((el) => [getComputedStyle(el).transitionProperty, getComputedStyle(el).transitionDuration])).toEqual(['opacity', '0.2s'])
  await expect.poll(() => img.evaluate((el) => getComputedStyle(el).opacity)).toBe('1')

  // Select messages: the tick scales in over 300 ms.
  await p.locator(`#m-${posted.id}`).click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Select messages' }).click()
  const tick = p.locator('.picked .pick-mark > svg').first()
  await tick.waitFor()
  expect(await tick.evaluate((el) => el.getAnimations().map((a) => [(a as CSSAnimation).animationName, a.effect!.getComputedTiming().duration, [...new Set((a.effect as KeyframeEffect).getKeyframes().flatMap((k) => Object.keys(k)))].filter((k) => !['offset', 'easing', 'composite', 'computedOffset'].includes(k))]))).toEqual([['tick-in', 300, ['transform']]])
  await p.context().close()
}, 60_000)
