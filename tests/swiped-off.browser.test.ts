// What a finger takes off the phone's screen is gone as its slide ends, as it is painted, however late the app answers
// (answersLate). The slide let go of the page before what is beneath was drawn without it, and it stood there once more.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { answersLate } from './flash-kit.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { inSight, more, paced, paintedFrames } from './painted-frames.ts'
import { stroke } from './touch-kit.ts'

const COLOURS = { taken: [200, 70, 60], beneath: [60, 160, 90] } as const
let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (behaviour) await f.stop() })

/** Each in its colour, with nothing on it, and its slides (`token`) so slow that every engine draws them on several frames: what
 *  was never seen to leave is not seen to come back. */
const coloured = (p: Page, token: string, taken: string, beneath: string, seconds = 3) => p.addStyleTag({ content: `:root { ${token}: ${seconds}s !important } ${taken} { background: rgb(${COLOURS.taken}) !important } ${beneath} { background: rgb(${COLOURS.beneath}) !important } :is(${taken}, ${beneath}) * { visibility: hidden !important }` })
/** What was in sight on each frame, from a film that has begun until some time after a finger has taken off what it holds. */
async function swiped(p: Page, film: Awaited<ReturnType<typeof paintedFrames>>) {
  await stroke(p, { x: 6, y: 500 }, 'right', [[60, 60], [150, 120], [280, 200]])
  await Promise.all([more(film, 12), p.waitForTimeout(2000)])
  await film.stop()
  return Promise.all(film.all.map((frame) => inSight(p, frame, { x: 0, y: 400, width: 393, height: 60 }, COLOURS)))
}
const sights = (all: Awaited<ReturnType<typeof swiped>>) => all.map((it) => [...it.keys()].sort().join(' and ') || 'nothing').filter((it, i, those) => it !== those[i - 1])
const quiet = (p: Page) => p.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || !Number.isFinite(a.effect!.getComputedTiming().endTime as number)))
/** A settings page of its own colour over what is beneath it, and how he gets there. */
const PAGES = {
  'a section of Settings': {
    taken: '.settings-push.page', beneath: '.settings-push.list',
    open: async (p: Page) => {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.user-panel-me').tap()
      await p.locator('.profile-dock button').tap()
      await p.locator('.settings-phone-row', { hasText: /^Appearance$/ }).tap()
    },
  },
  'a thread\'s settings over its page': {
    taken: '.settings-layer.phone .settings-push.list', beneath: '.sheet.panel-sheet',
    open: async (p: Page) => {
      await f.go(p, `#/c/${f.demo.thread.id}`)
      await p.locator('.chat-header .chat-title').tap()
      await p.locator('.channel-panel').waitFor()
      await quiet(p)
      await p.locator('.panel-sheet button[aria-label="Edit thread"]').first().tap()
    },
  },
}
for (const [what, { taken, beneath, open }] of Object.entries(PAGES)) test.skipIf(!behaviour)(`${what}, taken off by a finger, does not stand there again`, async () => {
  const p = await f.page({ width: 393, height: 852 }, { theme: 'dark' }, { touch: true, ios: true, scale: 2 })
  try {
    await answersLate(p)
    await open(p)
    await expect.poll(() => p.locator(taken).evaluate((el) => el.getBoundingClientRect().x).catch(() => -1), { message: 'it has come in' }).toBe(0)
    await coloured(p, '--page', taken, beneath)
    await quiet(p)
    await paced(p)
    await p.waitForTimeout(500)
    const film = await paintedFrames(p)
    await more(film, 2)
    expect(sights(await swiped(p, film))).toEqual(['taken', 'beneath and taken', 'beneath'])
  } finally { await p.context().close() }
}, 90_000)

// Taken where it was on its way in, it is pulled further than the screen is wide: no way is left for its slide to go.
test.skipIf(!behaviour)('a chat still on its way in, pulled past the edge by a finger, does not stand there again', async () => {
  const p = await f.page({ width: 393, height: 852 }, { theme: 'dark' }, { touch: true, ios: true, scale: 2 })
  try {
    await answersLate(p)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.sidebar.open').waitFor()
    await coloured(p, '--nav', '.app > .chat', '.sidebar', 6)
    await quiet(p)
    await paced(p)
    await p.waitForTimeout(500)
    const film = await paintedFrames(p)
    await more(film, 2)
    await p.locator(`.sidebar [data-nav="${f.demo.website.id}"]`).first().evaluate((el: HTMLElement) => el.click())
    await p.waitForFunction(() => { const { x } = document.querySelector('.app > .chat')!.getBoundingClientRect(); return x > 200 && x < 330 }, undefined, { polling: 'raf' })
    const pulled = p.evaluate(() => new Promise<number>((done) => document.addEventListener('touchend', () => done(document.querySelector('.app > .chat')!.getBoundingClientRect().x), { capture: true, once: true })))
    const all = await swiped(p, film), left = all.map((it) => it.get('taken')?.[0] ?? 393)
    expect(await pulled, 'he pulled it past the edge').toBeGreaterThanOrEqual(393)
    expect(sights(all)).toEqual(['beneath', 'beneath and taken', 'beneath'])
    expect(Math.min(...left), `never further in than where he took it: ${left}`).toBeGreaterThan(100)
  } finally { await p.context().close() }
}, 90_000)
