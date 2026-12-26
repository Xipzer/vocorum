// The phone's channel list under the iPhone app's keyboard: what ends the list at the account bar moves with the bar,
// by the same means, so no frame has rows under the bar or an empty strip over it. The rows themselves stand still.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (let i = 0; i < 40; i++) await f.demo.kimaki.threads.create({ name: `Garden row ${i}` })
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const KEYS = 336
const say = (p: Page, keyboard: number, ms = 60) => p.evaluate(([k, ms]) => { const r = document.documentElement; r.dataset['kbAt'] = String(Date.now()); r.style.setProperty('--kb-duration', `${ms}ms`); r.style.setProperty('--kb-height', `${k}px`); r.dataset['kb'] = k ? 'open' : 'closed' }, [keyboard, ms] as const)
const stills = process.env['GROUND_STILLS']

async function open(theme = '') {
  const p = await f.page('phone', theme ? { theme } : {}, { touch: true, ios: true, motion: true })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
  await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.sidebar.open .thread-search-tools input').waitFor()
  await p.waitForTimeout(600)
  return p
}
/** Heights on the screen: the bar, the ground's cut over the list, the ground's own box, and the rows. */
const places = (p: Page) => p.evaluate(() => {
  const top = (s: string) => document.querySelector(s)!.getBoundingClientRect().top, ground = document.querySelector('.list-ground')!
  const gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--phone-gap')) || 0
  const own = ground.firstElementChild!.getBoundingClientRect(), rows = [...document.querySelectorAll('.channel-list .channel')].map((r) => Math.round(r.getBoundingClientRect().top))
  return { bar: top('.sidebar > .user-panel'), cut: ground.getBoundingClientRect().top + gap, own: Math.round(own.bottom), rows: rows.slice(0, 12), rail: Math.round(top('.sidebar .rail')) }
})
/** Holds every move of the keyboard at `share` of its way. */
const hold = (p: Page, share: number) => p.evaluate((share) => {
  for (const a of document.getAnimations()) { const t = a.effect?.getComputedTiming(); if ((a.effect as KeyframeEffect).target instanceof Element && (a.effect as KeyframeEffect).target!.closest('.sidebar')) { a.pause(); a.currentTime = Number(t?.duration) * share } }
}, share)
const play = (p: Page) => p.evaluate(() => { for (const a of document.getAnimations()) a.finish() })

test.skipIf(!behaviour)('the list ends at the account bar in every frame as the keyboard comes and goes, and its rows stand still', async () => {
  const p = await open()
  try {
    const rest = await places(p)
    expect(rest.cut).toBeCloseTo(rest.bar, 0)
    await p.locator('.sidebar.open .thread-search-tools input').focus()
    for (const [to, from] of [[KEYS, 0], [0, KEYS]] as const) {
      await say(p, to, 5000)
      await expect.poll(() => p.evaluate(() => document.getAnimations().some((a) => (a.effect as KeyframeEffect).target instanceof Element && (a.effect as KeyframeEffect).target!.matches('.list-ground')))).toBe(true)
      // And nothing else: a transition of the same property beside it, and an iPhone draws neither.
      expect(await p.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSTransition && a.transitionProperty === 'translate' && ((a.effect as KeyframeEffect).target as Element).closest('.sidebar')).length)).toBe(0)
      // The keyboard's own clock moves the bar and the ground (keyboard.ts), as it does the message box.
      const clocks = await p.evaluate(() => document.getAnimations().filter((a) => a.id === 'kb-move').map((a) => [((a.effect as KeyframeEffect).target as Element).className, a.startTime]))
      expect(clocks.map(([name]) => name).sort().filter((n, i, all) => n !== all[i - 1])).toEqual(expect.arrayContaining(['list-ground', 'user-panel']))
      expect(new Set(clocks.map(([, at]) => at)).size).toBe(1)
      for (const share of [0.1, 0.3, 0.5, 0.8]) {
        await hold(p, share)
        const now = await places(p)
        expect(Math.abs(now.cut - now.bar), `${from} to ${to} at ${share}`).toBeLessThan(1)
        expect(now.bar).not.toBeCloseTo(rest.bar - from, 0)
        expect(now.own, 'its paint stands still').toBe(rest.own)
        expect(now.rows).toEqual(rest.rows)
        if (stills) await p.screenshot({ path: `${stills}/ground-${to ? 'up' : 'down'}-${share * 100}.png` })
      }
      await play(p)
      await expect.poll(async () => Math.round((await places(p)).bar)).toBe(Math.round(rest.bar - to))
    }
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('the bar and the ground stand still until the keyboard is seen moving, and their move begins there, never moved on its clock', async () => {
  const p = await open()
  try {
    const rest = await places(p)
    await p.locator('.sidebar.open .thread-search-tools input').focus()
    const [waiting, then] = await p.evaluate(async (k) => {
      const r = document.documentElement, turn = () => new Promise((done) => setTimeout(done, 0))
      const moves = () => document.getAnimations().filter((a) => a.id === 'kb-move' && ((a.effect as KeyframeEffect).target as Element).closest('.sidebar'))
      const now = () => ({ moves: moves().length, bar: document.querySelector('.sidebar > .user-panel')!.getBoundingClientRect().top })
      r.dataset['kbAt'] = String(Date.now()); r.style.setProperty('--kb-duration', '5000ms'); r.style.setProperty('--kb-height', `${k}px`); r.dataset['kb'] = 'open'
      await new Promise((done) => setTimeout(done, 40))
      const waiting = now()
      r.dataset['kbMoving'] = String(Date.now())
      await turn()
      return [waiting, { ...now(), at: moves().map((a) => [a.playState, Number(a.currentTime)] as const) }] as const
    }, KEYS)
    expect(waiting.moves).toBe(0)
    expect(waiting.bar).toBeCloseTo(rest.bar, 0)
    expect(then.moves).toBeGreaterThanOrEqual(3)
    // The keyboard's curve is some 28 ms ahead of its first move.
    for (const [state, at] of then.at) { expect(state).toBe('running'); expect(at).toBeGreaterThanOrEqual(0); expect(at).toBeLessThan(90) }
    await p.waitForTimeout(400)
    expect((await places(p)).bar).toBeLessThan(rest.bar - 5)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('with the keyboard up the last row and the last server scroll clear of the bar, and nothing under the ground is touched', async () => {
  const p = await open()
  try {
    await p.locator('.sidebar.open .thread-search-tools input').focus()
    await say(p, KEYS)
    await p.waitForTimeout(500)
    const bar = (await places(p)).bar
    const ends = () => p.evaluate(() => ['.channel-list', '.sidebar .rail'].map((s) => {
      const el = document.querySelector(s)!
      el.scrollTop = el.scrollHeight
      return [...el.querySelectorAll('button')].filter((b) => b.getClientRects().length).at(-1)!.getBoundingClientRect().bottom
    }))
    await expect.poll(async () => (await ends())[0]!, { message: 'the last row above the bar' }).toBeLessThanOrEqual(bar)
    const last = await ends()
    expect(last[0]!).toBeGreaterThan(bar - 60)
    expect(last[1]!).toBeLessThanOrEqual(bar)
    const under = await p.evaluate((y) => [20, 200].map((x) => document.elementFromPoint(x, y)?.closest('.list-ground, .rail, .channel-list')?.className), bar + 56 + 8)
    expect(under).toEqual(['list-ground', 'list-ground'])
    if (stills) await p.screenshot({ path: `${stills}/ground-end.png` })
    // Gone again, the last row is where it stands without a keyboard.
    await say(p, 0)
    await p.waitForTimeout(500)
    const end = await p.evaluate(() => { const el = document.querySelector('.channel-list')!; return Math.round(el.scrollHeight - el.clientHeight - el.scrollTop) })
    expect(end).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
