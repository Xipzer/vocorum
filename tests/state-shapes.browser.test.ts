// A state told without its colour: for whoever asked for it, each mark of a thread has a form of its own, in the list and as a dot. The
// page is read as an eye that sees no colour does. Nobody else meets any of it.
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const STATES = ['unread', 'busy', 'waiting', 'failed', 'background']
const open = async (screen: 'desktop' | 'phone', kept: Record<string, string>) => {
  const p = await f.page(screen, kept, { touch: screen === 'phone' })
  await f.go(p, screen === 'phone' ? '#/' : `#/c/${f.demo.website.id}`)
  await p.locator('.channel').first().waitFor()
  return p
}
/** The outline of each mark at four times its size: where it is drawn, never how bright. */
async function forms(p: Page, of: 'row' | 'dot') {
  const paper = await p.evaluate(() => document.documentElement.dataset['theme'] === 'light') ? '#fff' : '#000'
  await p.evaluate(({ of, states, paper }) => {
    const ground = document.createElement('div')
    ground.id = 'marks'
    ground.style.cssText = 'position: fixed; inset: 0 auto auto 0; z-index: 99999; width: 40px; zoom: 4; --list-inset: 0px'
    for (const state of states) {
      const at = document.createElement(of === 'row' ? 'div' : 'p')
      at.style.cssText = `position: relative; width: 40px; height: 40px; min-height: 0; margin: 0; padding: 0; border-radius: 0; background: ${paper}; overflow: hidden; display: grid; place-items: center`
      if (of === 'row') { at.className = `channel${state === 'unread' ? ' unread' : ''}`; if (state !== 'unread') at.dataset['threadActivity'] = state; at.style.setProperty('--row-indent', '-16px') }
      else at.append(Object.assign(document.createElement('i'), { className: `st ${state === 'unread' ? 'done' : state}` }))
      ground.append(at)
    }
    document.querySelector('.app')!.append(ground)
  }, { of, states: STATES, paper })
  const { data, info } = await sharp(await p.locator('#marks').screenshot()).greyscale().raw().toBuffer({ resolveWithObject: true })
  await p.evaluate(() => document.getElementById('marks')!.remove())
  const side = info.width
  return STATES.map((_, n) => Array.from({ length: side * side }, (_, i) => data[(n * side * side + i) * info.channels]!).map((v) => Math.abs(v - (paper === '#fff' ? 255 : 0)) > 60))
}
const apart = (a: boolean[], b: boolean[]) => a.filter((on, i) => on !== b[i]).length
/** The pairs of states with one outline. */
const alike = (all: boolean[][]) => STATES.flatMap((a, i) => STATES.slice(i + 1).flatMap((b, k) => apart(all[i]!, all[i + 1 + k]!) < 40 ? [`${a} ${b}`] : []))

for (const theme of ['dark', 'light', 'ash'])
  test.skipIf(!behaviour)(`each state has its own form in grey, for whoever asked for it; ${theme}`, async () => {
    for (const screen of ['desktop', 'phone'] as const) {
      const p = await open(screen, { theme, 'state-shapes': 'on' })
      const eye = await p.context().newCDPSession(p).catch(() => null)
      await eye?.send('Emulation.setEmulatedVisionDeficiency', { type: 'achromatopsia' })
      for (const of of ['row', 'dot'] as const) {
        const seen = await forms(p, of)
        expect(seen.every((one) => one.some(Boolean)), `${screen} ${of}: each is there`).toBe(true)
        // Working is told by the ring around it, which breathes and is not measured here.
        expect(alike(seen).filter((pair) => pair !== 'unread busy'), `${screen} ${of}`).toEqual([])
      }
      await p.context().close()
    }
  }, 90_000)

test.skipIf(!behaviour)('nobody else sees a change; the switch gives the shapes, and so does a system asked for more contrast', async () => {
  const p = await open('desktop', {})
  const on = () => p.evaluate(() => document.documentElement.hasAttribute('data-shapes'))
  expect(await on()).toBe(false)
  expect(alike(await forms(p, 'dot'))).toEqual(expect.arrayContaining(['unread waiting', 'unread failed', 'waiting failed']))
  await p.emulateMedia({ contrast: 'more' })
  await expect.poll(on).toBe(true)
  await p.emulateMedia({ contrast: 'no-preference' })
  await expect.poll(on).toBe(false)
  const settings = async () => {
    await p.getByRole('button', { name: 'Settings', exact: true }).click()
    await p.getByRole('button', { name: 'User Settings' }).click()
    await p.getByRole('button', { name: 'Accessibility', exact: true }).first().click()
    return p.getByRole('switch', { name: 'Shapes for states' })
  }
  await (await settings()).click()
  expect(await on()).toBe(true)
  // Kept, and there before the first paint.
  await p.reload({ waitUntil: 'commit' })
  await expect.poll(on).toBe(true)
  await p.locator('.composer textarea').first().waitFor()
  await (await settings()).click()
  expect(await on()).toBe(false)
  await p.context().close()
}, 90_000)
