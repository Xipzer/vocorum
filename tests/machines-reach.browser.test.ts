// Machines on a phone and an iPad (Xipz, 19 Dec: every control a finger uses has a 44pt reach):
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
  test.skipIf(!behaviour)(`${name}: Machines' Log, Terminal, log tabs and Expand log have a 44pt reach`, async () => {
    const { p, panel } = await open(size)
    try {
      const acts = panel.locator('.db-machine-acts').first()
      for (const label of ['Log', 'Terminal']) expect([label, await reach(acts.getByRole('button', { name: new RegExp(`^${label} `) }))]).toEqual([label, [true, true, true]])
      await panel.getByRole('tab', { name: 'Logs', exact: true }).tap()
      const log = panel.locator('.db-log')
      await log.waitFor()
      for (const tab of ['Studio', 'Laptop']) expect([tab, await reach(log.getByRole('tab', { name: tab }))]).toEqual([tab, [true, true, true]])
      const expand = log.getByRole('button', { name: 'Expand log' })
      expect(await reach(expand)).toEqual([true, true, true])
      // The reach is the control's own: a tap low on Expand log opens the log, a tap high on a tab picks it.
      const box = (await expand.boundingBox())!
      await p.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2 + 18)
      await log.getByRole('button', { name: 'Collapse log' }).waitFor()
      const tab = log.getByRole('tab', { name: 'Laptop' }), at = (await tab.boundingBox())!
      await p.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2 - 18)
      await expect.poll(() => tab.getAttribute('aria-selected')).toBe('true')
    } finally { await p.context().close() }
  }, 60_000)
