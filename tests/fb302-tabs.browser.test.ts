// Agents, Machines and Inbox reopen on the tab they were left on, for a few minutes.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

const later = (p: Page, ms: number) => p.evaluate(ms => { const now = Date.now; Date.now = () => now() + ms }, ms)
const tabs = (panel: Locator) => panel.locator('.dashboard-tabs, .inbox-tabs').first()
const selected = (panel: Locator) => tabs(panel).locator('[role=tab][aria-selected=true]').innerText()

for (const phone of [false, true]) {
  test.skipIf(!ready)(`each drawer reopens on its last tab, then on its first after five minutes (${phone ? 'phone' : 'desktop'})`, async () => {
    const p = await f.page(phone ? 'phone' : 'desktop', { theme: 'dark' }, phone ? { ios: true } : {})
    const press = (l: Locator) => phone ? l.tap() : l.click()
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (phone) await press(p.getByRole('button', { name: 'Channels' }).first())
      const drawers = [
        { button: p.locator('.agents-button'), panel: p.locator('.agents-panel'), pick: 'Failed', first: '' },
        { button: p.locator('.machines-button'), panel: p.locator('.machines-panel'), pick: 'Logs', first: '' },
        { button: p.locator('.inbox-button').first(), panel: p.locator('.inbox-panel'), pick: 'Unreads', first: '' },
      ]
      // Its X where it has one (the Inbox dropdown on a computer has none), else Escape.
      const shut = async (d: typeof drawers[number]) => {
        const x = d.panel.locator('.panel-close').first()
        if (await x.isVisible()) await press(x)
        else await p.keyboard.press('Escape')
        await d.panel.waitFor({ state: 'detached' })
      }
      const reopen = async (d: typeof drawers[number]) => {
        await shut(d)
        await press(d.button)
        await d.panel.waitFor()
      }
      for (const d of drawers) {
        await press(d.button)
        await d.panel.waitFor()
        // Where it opens on its own (Agents: Waiting while something waits).
        d.first = await selected(d.panel)
        expect(d.first).not.toContain(d.pick)
        await press(tabs(d.panel).getByRole('tab', { name: d.pick }))
        await expect.poll(() => selected(d.panel)).toContain(d.pick)
        await reopen(d)
        expect(await selected(d.panel)).toContain(d.pick)
        await shut(d)
      }
      // Each drawer keeps its own; then the time runs out for all of them.
      await later(p, 5 * 60_000)
      for (const d of drawers) {
        await press(d.button)
        await d.panel.waitFor()
        expect(await selected(d.panel)).toBe(d.first)
        await shut(d)
      }
    } finally { await p.context().close() }
  }, 45_000)
}
