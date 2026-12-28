// Machines on a phone and an iPad (every control a finger uses has a 44pt reach):
// a machine's Log and Terminal, the log's machine tabs and its Expand log are drawn small, as the
// panel's density wants, and each still takes a finger 21px off its centre, up or down.

import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const machines = ['Studio', 'Laptop'].map((name) => ({ name, online: true, running: 1, waiting: 0, failed: 0 }))

// A finger at the control's centre and 21px above and below it lands on the control.
const reach = (control: Locator) => control.evaluate((el) => {
  const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2
  return [-21, 0, 21].map((dy) => el.contains(document.elementFromPoint(x, y + dy)))
})

async function open(size: { width: number; height: number }) {
  const p: Page = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
  await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines, sessions: [] } }))
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (size.width < 768) await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.user-panel > .machines-button').tap()
  const panel = p.locator('.machines-panel')
  await panel.waitFor()
  await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.catch(() => {}))))
  return { p, panel }
}

for (const [name, size] of [['a phone', { width: 390, height: 844 }], ['an iPad', { width: 820, height: 1180 }]] as const)
  test.skipIf(!behaviour)(`${name}: Machines' Log, Terminal, and the machines of Logs have a 44pt reach`, async () => {
    const { p, panel } = await open(size)
    try {
      // On a phone they are rows of the page behind the machine's line.
      if (size.width < 768) {
        await panel.locator('.settings-item.opens', { hasText: 'Studio' }).tap()
        const behind = panel.locator('.behind')
        for (const label of ['Open terminal', 'Log']) expect([label, await reach(behind.getByRole('button', { name: label, exact: true }))]).toEqual([label, [true, true, true]])
        await behind.locator('.settings-phone-head button').tap()
        await behind.waitFor({ state: 'detached' })
      } else {
        const acts = panel.locator('.db-machine-acts').first()
        for (const label of ['Log', 'Terminal']) expect([label, await reach(acts.getByRole('button', { name: new RegExp(`^${label} `) }))]).toEqual([label, [true, true, true]])
      }
      await panel.getByRole('tab', { name: 'Logs', exact: true }).tap()
      const chips = panel.getByRole('group', { name: 'Machines' })
      await chips.waitFor()
      for (const name of ['Studio', 'Laptop']) expect([name, await reach(chips.getByRole('button', { name }))]).toEqual([name, [true, true, true]])
      // The reach is the control's own: a tap high on a machine turns it off.
      const chip = chips.getByRole('button', { name: 'Laptop' }), at = (await chip.boundingBox())!, was = await chip.getAttribute('aria-pressed')
      await p.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2 - 18)
      await expect.poll(() => chip.getAttribute('aria-pressed')).toBe(was === 'true' ? 'false' : 'true')
    } finally { await p.context().close() }
  }, 60_000)
