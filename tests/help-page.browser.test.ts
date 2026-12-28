// The page of Help itself: what this hub does not have is not listed and a search says so, the address of a topic in a chat opens it
// here, and its pictures move only while somebody looks. The ways on the screen: help-walks.browser.test.ts.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 240_000)
afterAll(async () => { await f?.stop() })

const moves = (p: Page) => p.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.getTiming().iterations === Infinity && (a.effect as KeyframeEffect).target?.closest('.help')).length)
const inUse = (p: Page, on: boolean) => p.evaluate((on) => { Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => on }); window.dispatchEvent(new Event(on ? 'focus' : 'blur')) }, on)

test.skipIf(!ready)('a topic this hub cannot do is not listed, and a search for it says so', async () => {
  const p = await f.page('desktop')
  await f.go(p, '#/x/help')
  const find = p.getByRole('searchbox', { name: 'Search in Help' })
  await p.locator('.help-groups').waitFor()
  expect(await p.locator('.help-groups').getByText('Let a friend’s agent ask yours once').count()).toBe(0)
  await find.fill('copy pass')
  await expect.poll(() => p.locator('.help-found').innerText()).toBe('“Let a friend’s agent ask yours once”: this Vocorum does not have it.')
  // A whole question finds what fits most of it.
  await find.fill('how do I stop the agent from working')
  await expect.poll(() => p.locator('.help-hit b').first().innerText()).toBe('Stop it')
  await find.press('Enter')
  await p.locator('.help-words h1').getByText('Stop it').waitFor()
  await p.context().close()
})

test.skipIf(!ready)('the address of a topic opens it here, whatever address of the hub its writer knew', async () => {
  const p = await f.page('desktop')
  await f.demo.thread.send('Like this: [Stop it](https://hub.example/#/x/help/stop)')
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator('.app > .chat').getByRole('link', { name: 'Stop it' }).click()
  await p.locator('.help-words h1').getByText('Stop it').waitFor()
  expect(p.context().pages()).toHaveLength(1)
  await p.context().close()
})

test.skipIf(!behaviour)('a picture moves only while somebody looks at it', async () => {
  const p = await f.page('desktop')
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, '#/x/help')
  await inUse(p, true)
  await p.locator('.help-card').nth(3).waitFor()
  await expect.poll(() => moves(p)).toBe(0)
  expect(await p.locator('.help-stage[data-runs]').count()).toBe(0)
  await f.go(p, '#/x/help/talk')
  const runs = p.locator('.help-stage[data-runs]')
  await runs.waitFor()
  await inUse(p, false)
  await runs.waitFor({ state: 'detached' })
  expect(await moves(p)).toBe(0)
  await inUse(p, true)
  await runs.waitFor()
  await p.emulateMedia({ reducedMotion: 'reduce' })
  await runs.waitFor({ state: 'detached' })
  await p.context().close()
})
