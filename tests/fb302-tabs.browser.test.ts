// Agents, Machines and Inbox reopen on the tab he left them on, for a few minutes. Waiting wins
// while something waits; a tab the app picked (Waiting, the Mentions entry) is never kept as his.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

// The memory runs on the page's steady clock; the wall clock is moved too, to show it is not read.
const later = (p: Page, ms: number) => p.evaluate(ms => {
  const steady = performance.now.bind(performance), wall = Date.now
  performance.now = () => steady() + ms
  Date.now = () => wall() - ms
}, ms)
const tabs = (panel: Locator) => panel.locator('.dashboard-tabs, .inbox-tabs').first()
const selected = (panel: Locator) => tabs(panel).locator('[role=tab][aria-selected=true]').innerText()

// Something waits from the start, and on a computer it is dismissed in the panel: the count
// changes without live events, which the test kit's WebKit windows do not receive.
for (const phone of [false, true]) {
  test.skipIf(!ready)(`each drawer reopens on his last tab, Waiting wins while something waits (${phone ? 'phone' : 'desktop'})`, async () => {
    const p = await f.page(phone ? 'phone' : 'desktop', { theme: 'dark' }, phone ? { ios: true } : {})
    const press = (l: Locator) => phone ? l.tap() : l.click()
    const since = new Date(Date.now() - 60_000).toISOString()
    const ask = { id: f.demo.thread.id, title: 'Review the cover', state: 'waiting', since, ask: { text: 'Which cover?', messageId: '101' } }
    await p.route('**/client/overview*', r => r.fulfill({ json: { machines: [], sessions: [ask] } }))
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (phone) await press(p.getByRole('button', { name: 'Channels' }).first())
      const agents = { button: p.locator('.agents-button'), panel: p.locator('.agents-panel') }
      await expect.poll(() => agents.button.locator('.count-badge').allTextContents()).toEqual(['1'])
      const drawers = [
        { ...agents, pick: 'Done', first: '', settled: 'Running' },
        { button: p.locator('.machines-button'), panel: p.locator('.machines-panel'), pick: 'Logs', first: '', settled: '' },
        { button: p.locator('.inbox-button').first(), panel: p.locator('.inbox-panel'), pick: 'Unreads', first: '', settled: '' },
      ]
      // Its X where it has one (the Inbox dropdown on a computer has none), else Escape.
      const shut = async (d: { panel: Locator }) => {
        const x = d.panel.locator('.panel-close').first()
        if (await x.isVisible()) await press(x)
        else await p.keyboard.press('Escape')
        await d.panel.waitFor({ state: 'detached' })
      }
      const open = async (d: { button: Locator; panel: Locator }) => { await press(d.button); await d.panel.waitFor() }
      for (const d of drawers) {
        await open(d)
        d.first = await selected(d.panel)
        expect(d.first).not.toContain(d.pick)
        await press(tabs(d.panel).getByRole('tab', { name: d.pick }))
        await expect.poll(() => selected(d.panel)).toContain(d.pick)
        await shut(d)
        await open(d)
        // Agents: Waiting wins over his Done while the agent still waits.
        expect(await selected(d.panel)).toContain(d === drawers[0] ? 'Waiting' : d.pick)
        await shut(d)
      }
      expect(drawers[0]!.first).toContain('Waiting')
      if (!phone) {
        // Nothing waits any more: his own tab comes back.
        await open(agents)
        const row = agents.panel.locator('.ov-item', { hasText: 'Review the cover' })
        await row.hover()
        await row.getByRole('button', { name: 'Dismiss' }).click()
        await expect.poll(() => agents.button.locator('.count-badge').count()).toBe(0)
        await shut(agents)
        await open(agents)
        expect(await selected(agents.panel)).toContain('Done')
        await shut(agents)
      }
      // Five steady minutes on, every drawer forgets, though the wall clock went back.
      await later(p, 5 * 60_000)
      for (const d of drawers) {
        await open(d)
        expect(await selected(d.panel)).toContain(!phone && d.settled ? d.settled : d.first)
        await shut(d)
      }
    } finally { await p.context().close() }
  }, 60_000)
}

test.skipIf(!ready)('the Mentions entry opens Mentions without making it the Inbox tab', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const inbox = p.locator('.inbox-panel')
    const tabOf = () => inbox.locator('.inbox-tabs [role=tab][aria-selected=true]').innerText()
    await p.evaluate(() => { location.hash = '#/inbox' })
    await inbox.waitFor()
    expect(await tabOf()).toContain('Mentions')
    await p.keyboard.press('Escape')
    await inbox.waitFor({ state: 'detached' })
    await p.locator('.inbox-button').first().click()
    await inbox.waitFor()
    expect(await tabOf()).toContain('For you')
    // Chosen inside the Inbox, Mentions is kept.
    await inbox.locator('.inbox-tabs').getByRole('tab', { name: 'Mentions' }).click()
    await p.keyboard.press('Escape')
    await inbox.waitFor({ state: 'detached' })
    await p.locator('.inbox-button').first().click()
    await inbox.waitFor()
    expect(await tabOf()).toContain('Mentions')
  } finally { await p.context().close() }
}, 30_000)
