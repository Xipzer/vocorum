// What a finger takes off the phone's screen is gone as its slide ends, as it is painted. The slide let go of the page before
// what is beneath was drawn without it, and it stood there once more for a frame.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { inSight, more, paced, paintedFrames } from './painted-frames.ts'
import { stroke } from './touch-kit.ts'

const COLOURS = { taken: [200, 70, 60], beneath: [60, 160, 90] } as const
let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (behaviour) await f.stop() })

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
    await open(p)
    await expect.poll(() => p.locator(taken).evaluate((el) => el.getBoundingClientRect().x).catch(() => -1), { message: 'it has come in' }).toBe(0)
    await quiet(p)
    await p.addStyleTag({ content: `${taken} { background: rgb(${COLOURS.taken}) !important } ${beneath} { background: rgb(${COLOURS.beneath}) !important } :is(${taken}, ${beneath}) * { visibility: hidden !important }` })
    await paced(p)
    await p.waitForTimeout(500)
    const film = await paintedFrames(p)
    await more(film, 2)
    await stroke(p, { x: 6, y: 500 }, 'right', [[60, 60], [150, 120], [280, 200]])
    await Promise.all([more(film, 12), p.waitForTimeout(1000)])
    await film.stop()
    const all = await Promise.all(film.all.map(async (frame) => [...(await inSight(p, frame, { x: 0, y: 400, width: 393, height: 60 }, COLOURS)).keys()].sort().join(' and ') || 'nothing'))
    const seen = all.filter((it, i) => it !== all[i - 1])
    expect([seen[0], seen.indexOf('beneath')], seen.join(', then ')).toEqual(['taken', seen.length - 1])
  } finally { await p.context().close() }
}, 90_000)
