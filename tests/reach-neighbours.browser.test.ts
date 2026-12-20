// A reach stops at another control (52-accessibility.css): no control loses a px of its own to the reach of
// the one beside it, and no word inside a control is under its own reach. Read on what has a reach beside
// something else: a panel's tabs with their counts, the search results under the Newest and Oldest tabs, and the
// three actions in an iPad channel page's head. Each px of each control is read with the reaches and again with
// every reach out of the way (`.reach`, `::before` and `::after` take no finger): a px a control has only without
// them is taken by a reach. (A px outside a control's round corners is nobody's own.)

import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const NOW = new Date().toISOString()
const sessions = [
  { id: '8001', title: 'Fix the flaky gateway test', machine: 'Studio', state: 'busy', since: NOW },
  { id: '8002', title: 'Release notes for 2.4', machine: 'Studio', state: 'waiting', since: NOW, ask: { text: 'Which version name?', messageId: '101' } },
  { id: '8003', title: 'Move site to static hosting', machine: 'Studio', state: 'failed', since: NOW },
]

const CONTROLS = 'button, a[href], [role=tab], .result'
const owners = (scope: Locator) => scope.evaluate((root, CONTROLS) => {
  const name = (e: Element) => ((e.getAttribute('aria-label') ?? e.textContent ?? '').trim() || e.className).slice(0, 28)
  return [...root.querySelectorAll<HTMLElement>(CONTROLS)].filter((c) => c.offsetWidth > 0 && !c.closest('[aria-hidden=true]')).flatMap((c) => {
    const r = c.getBoundingClientRect(), px: Array<{ c: string; own: boolean; by: string }> = []
    for (let y = Math.ceil(Math.max(0, r.top)); y < Math.min(innerHeight, r.bottom); y++) for (let x = Math.ceil(Math.max(0, r.left)); x < Math.min(innerWidth, r.right); x += 2) {
      const hit = document.elementFromPoint(x, y), own = Boolean(hit && c.contains(hit)), other = own || !hit ? null : hit.closest(CONTROLS)
      px.push({ c: name(c), own, by: other && !other.contains(c) ? name(other) : '' })
    }
    return px
  })
}, CONTROLS)
async function taken(p: Page, scope: Locator) {
  const withReach = await owners(scope)
  const off = await p.addStyleTag({ content: '.reach, *::before, *::after { pointer-events: none !important }' })
  const without = await owners(scope)
  await off.evaluate((el) => (el as Element).remove())
  expect(without.length).toBe(withReach.length)
  return [...new Set(withReach.flatMap((w, i) => w.by && without[i]!.own ? [`"${w.c}" under the reach of "${w.by}"`] : []))]
}
// The words inside each control whose middle is not theirs: something lies over them.
const covered = (scope: Locator) => scope.evaluate((root) => [...root.querySelectorAll('[role=tab] *, .tab *')].filter((w) => {
  const r = w.getBoundingClientRect()
  return (w.textContent ?? '').trim() && r.width > 0 && !w.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
}).map((w) => `${w.className}: ${(w.textContent ?? '').trim()}`))

for (const [name, size] of [['a phone', { width: 390, height: 844 }], ['an iPad', { width: 820, height: 1180 }]] as const)
  test.skipIf(!behaviour)(`${name}: a reach stops at the control beside it, and lies under its own words`, async () => {
    // A panel's tabs with their counts: each count is at its own place, not under its tab's reach.
    let p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
    try {
      await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines: [{ name: 'Studio', online: true, running: 1, waiting: 1, failed: 1 }], sessions } }))
      await f.go(p, `#/c/${f.demo.website.id}`)
      if (size.width < 768) await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.user-panel > .agents-button').tap()
      const tabs = p.locator('.agents-panel [role=tablist]').first()
      await tabs.locator('.count-badge').first().waitFor()
      await p.waitForTimeout(300)
      expect.soft(['tab counts and words', await covered(tabs)]).toEqual(['tab counts and words', []])
      expect.soft(['panel tabs', await taken(p, tabs)]).toEqual(['panel tabs', []])
    } finally { await p.context().close() }
    // Search: the results under the Newest and Oldest tabs are their own to their top.
    p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.getByRole('button', { name: 'Search messages', exact: true }).filter({ visible: true }).first().tap()
      await p.locator('.search-line input').first().fill('the')
      await p.keyboard.press('Enter')
      const meta = p.locator('.panel-meta:has(> .panel-tabs)')
      await meta.waitFor()
      await p.locator('.result').first().waitFor()
      await p.waitForTimeout(300)
      const list = meta.locator('xpath=..')
      expect.soft(['search sort and results', await taken(p, list)]).toEqual(['search sort and results', []])
    } finally { await p.context().close() }
    // An iPad channel page's head: Search, Notifications, Edit channel and More, 4px apart.
    if (size.width < 768) return
    p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.chat-header .chat-title').first().tap()
      const acts = p.locator('.channel-page-acts')
      await acts.locator('.icon-button').nth(2).waitFor()
      await p.waitForTimeout(300)
      expect(['channel page actions', await taken(p, acts)]).toEqual(['channel page actions', []])
    } finally { await p.context().close() }
  }, 120_000)
