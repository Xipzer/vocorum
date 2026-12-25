// Row 9 of the fold defaults: the Workspace button's dot (something there waits on him) follows the
// Workspace when it leaves the toolbar, onto More in a narrow header; on a phone and an iPad it is on
// the Workspace's own button in the bar. FOLD_SHOTS takes the pair's stills.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
// The agent of the demo thread asked him to look at a paper: its Workspace waits on him.
const thread = () => `#/c/${f.demo.thread.id}`
// Every version he is asked to look at anew: looked at on one device, it is looked at on all.
const asks = async () => {
  const put = await fetch(`${f.hub.localUrl}/hub/workspace/${f.demo.thread.id}/items/plan`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'text/markdown', 'x-ws-kind': 'doc', 'x-ws-title': 'The%20plan', 'x-ws-show': '1' }, body: '# The plan' })
  if (!put.ok) throw new Error(await put.text())
}
const NARROW = { width: 900, height: 900 }

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await asks()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const dot = (p: Page, selector: string) => p.locator(selector).first().evaluate((el) => getComputedStyle(el, '::after').content !== 'none' && getComputedStyle(el, '::after').display !== 'none')

test.skipIf(!behaviour)('in a narrow header the dot is on More, and on a phone and an iPad on the button itself', async () => {
  const p = await f.page(NARROW)
  await f.go(p, thread())
  await p.locator('.composer textarea').waitFor()
  // A 900px window leaves the chat under 640px: the Workspace button leaves the toolbar.
  await expect.poll(() => p.locator('.chat-header').getByRole('button', { name: /^Workspace/ }).count()).toBe(0)
  // The card comes with the chat's messages, which may be a moment behind the box.
  await expect.poll(() => dot(p, '.chat-header button[aria-label="More"]')).toBe(true)
  await p.getByRole('button', { name: 'More', exact: true }).click()
  await p.getByRole('menuitem', { name: 'Workspace · needs you' }).waitFor()
  await p.context().close()

  for (const size of ['phone', { width: 1024, height: 768 }] as const) {
    await asks()
    const m = await f.page(size, {}, { touch: true })
    await f.go(m, thread())
    await m.locator('.composer textarea').waitFor()
    await expect.poll(() => dot(m, '.chat-header .icon-button.with-dot.phone-only-button')).toBe(true)
    // One press opens it, and it stands nowhere else.
    await m.locator('.chat-header').getByRole('button', { name: /^Workspace/ }).tap()
    await m.locator('.workspace-pop').waitFor()
    await m.goBack()
    await m.locator('.workspace-pop').waitFor({ state: 'detached' })
    await m.locator('.composer textarea').waitFor()
    await m.locator('.chat-header .chat-title').tap()
    await m.getByRole('button', { name: 'More options' }).tap()
    await m.getByRole('menuitem', { name: /^Linked sessions/ }).waitFor()
    expect(await m.getByRole('menuitem', { name: /^Workspace/ }).count()).toBe(0)
    await m.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('on a wide header the Workspace and the linked sessions can be seen', async () => {
  const p = await f.page({ width: 1440, height: 900 })
  await f.go(p, thread())
  await p.locator('.composer textarea').waitFor()
  for (const name of [/^Workspace/, /^Linked sessions/]) {
    await expect.poll(() => p.locator('.chat-header').getByRole('button', { name }).evaluateAll((all) => all.some((el) => el.checkVisibility({ opacityProperty: true })))).toBe(true)
  }
  await p.context().close()
}, 30_000)

test.skipIf(!stills)('stills: a thread waiting on him, the Workspace button folded away', async () => {
  const p = await f.page(NARROW)
  await f.go(p, thread())
  await p.locator('.composer textarea').waitFor()
  await p.waitForTimeout(600)
  await still(p, '09-narrow')
  await p.context().close()
  const m = await f.page('phone')
  await f.go(m, thread())
  await m.locator('.composer textarea').waitFor()
  await m.waitForTimeout(600)
  await still(m, '09-phone')
  await m.context().close()
}, 60_000)
