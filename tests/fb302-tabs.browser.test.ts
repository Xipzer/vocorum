// Agents, Machines and Inbox reopen on the tab he left them on, for a few minutes. Waiting wins
// only for a wait begun since he last had Agents open; a tab the app picked (Waiting, the Mentions
// entry) is never kept as his.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

// Moves the page's clocks: the steady one by `steady`, the wall one by `wall`.
const later = (p: Page, steady: number, wall = steady) => p.evaluate(([steady, wall]: [number, number]) => {
  const s = performance.now.bind(performance), w = Date.now
  performance.now = () => s() + steady
  Date.now = () => w() + wall
}, [steady, wall] as [number, number])
const tabs = (panel: Locator) => panel.locator('.dashboard-tabs, .inbox-tabs').first()
// The tab's name, without its count.
const selected = async (panel: Locator) => (await tabs(panel).locator('[role=tab][aria-selected=true]').innerText()).split('\n')[0]!.trim()

// Something waits from the start, long before he opens anything. A new wait arrives as a fresh
// overview after a reconnect, which the test kit's WebKit windows see too (they get no live events).
for (const phone of [false, true]) {
  test.skipIf(!ready)(`each drawer reopens on his last tab, Waiting wins for a new wait (${phone ? 'phone' : 'desktop'})`, async () => {
    const p = await f.page(phone ? 'phone' : 'desktop', { theme: 'dark' }, phone ? { ios: true } : {})
    const press = (l: Locator) => phone ? l.tap() : l.click()
    const since = new Date(Date.now() - 60_000).toISOString()
    const ask = { id: f.demo.thread.id, title: 'Review the cover', state: 'waiting', since, ask: { text: 'Which cover?', messageId: '101' } }
    const sessions = [ask]
    await p.route('**/client/overview*', r => r.fulfill({ json: { machines: [], sessions } }))
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (phone) await press(p.getByRole('button', { name: 'Channels' }).first())
      const agents = { button: p.locator('.agents-button'), panel: p.locator('.agents-panel') }
      await expect.poll(() => agents.button.locator('.count-badge').allTextContents()).toEqual(['1'])
      const drawers = [
        { ...agents, pick: 'Failed', first: '', lasts: false },
        { button: p.locator('.machines-button'), panel: p.locator('.machines-panel'), pick: 'Logs', first: '', lasts: true },
        // A phone's Inbox has no tabs to keep (as Discord's Notifications): its one page every time.
        ...phone ? [] : [{ button: p.locator('.inbox-button').first(), panel: p.locator('.inbox-panel'), pick: 'Unreads', first: '', lasts: false }],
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
        // Agents too: the agent that waits was waiting when he left, so his Failed comes back.
        expect(await selected(d.panel)).toContain(d.pick)
        await shut(d)
      }
      expect(drawers[0]!.first).toContain('Waiting')
      // Another agent begins waiting: Waiting wins once, then his Failed comes back. (A live event:
      // the test kit's WebKit windows get none, so there the unit test covers this step.)
      if (engine !== 'webkit') {
        const fresh = { ...ask, id: f.demo.website.id, title: 'Publish the preview', since: new Date().toISOString(), ask: { text: 'Publish now?', messageId: '102' } }
        sessions.push(fresh)
        f.hub.events.send('SESSION_STATE', fresh, { channelId: fresh.id })
        await expect.poll(() => agents.button.locator('.count-badge').allTextContents(), { timeout: 8_000 }).toEqual(['2'])
        await open(agents)
        expect(await selected(agents.panel)).toContain('Waiting')
        await shut(agents)
        await open(agents)
        expect(await selected(agents.panel)).toContain('Failed')
        await shut(agents)
      }
      // Five steady minutes on, though the wall clock went back, every drawer forgets, but Machines: its tab is kept on the device.
      await later(p, 5 * 60_000, -5 * 60_000)
      for (const d of drawers) {
        await open(d)
        expect(await selected(d.panel)).toContain(d.lasts ? d.pick : d.first)
        await shut(d)
      }
      // A night asleep: the wall clock runs on while the steady clock stands still.
      for (const d of drawers.slice(1)) {
        await open(d)
        await press(tabs(d.panel).getByRole('tab', { name: d.pick }))
        await shut(d)
      }
      await later(p, 1000, 10 * 60 * 60_000)
      for (const d of drawers.slice(1)) {
        await open(d)
        expect(await selected(d.panel)).toContain(d.lasts ? d.pick : d.first)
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
