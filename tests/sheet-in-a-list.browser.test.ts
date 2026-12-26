// A sheet or a menu that a row opens is drawn beside the row in the page, and its list glides whatever changes in it
// (rows-glide.ts). It is none of the rows: all of it is there from its first frame, where it had faded in as a new row does, and
// it stands in the screen, not in a box on its way, also when a line comes in over the row meanwhile.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { openDashboardTab } from './dashboard-tab.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { await f?.stop() })

const DAY = 86_400_000
const login = (who: string, used: number) => ({ id: `Claude:${who}`, provider: 'Claude', kind: 'plan', name: 'Ultra', account: `${who}@example.test`, status: 'ok', active: true, machines: ['studio'], active_on: ['studio'], threads: [], at: Date.now(), limits: [{ id: 'week', label: 'Week', used, window: 7 * DAY, resets_at: Date.now() + DAY }] })
const session = (id: string, title: string) => ({ id, title, state: 'waiting', since: new Date().toISOString(), machine: 'studio', project: 'library', projectId: null, lastMessageId: '900', ask: { text: 'Which of the two should go out tomorrow?', messageId: '101' } })

type Seen = { there: number; box: string }
/** From now on, in every frame: how much of the sheet is there, with all it stands in, and the box it has. */
const watch = (p: Page) => p.evaluate(() => {
  const seen: Seen[] = Object.assign(window, { seen: [] as Seen[] }).seen
  const look = () => {
    const sheet = document.querySelector('.sheet-layer .sheet')
    if (sheet) {
      let there = 1
      for (let at: Element | null = sheet; at; at = at.parentElement) there *= Number(getComputedStyle(at).opacity)
      const { left, top, width, height } = sheet.closest('.sheet-layer')!.getBoundingClientRect()
      seen.push({ there, box: [left, top, width, height].map(Math.round).join() })
    }
    requestAnimationFrame(look)
  }
  look()
})
const frames = (p: Page) => p.evaluate(() => (window as unknown as { seen: Seen[] }).seen.length)

const LISTS = [
  { name: 'an account in use', tab: 'Usage', panel: '.machines-panel', open: '.db-account' },
  { name: 'a thread that waits', tab: 'Waiting', panel: '.agents-panel', open: '.hold-row-a11y' },
] as const
for (const size of ['phone', 'desktop'] as const) for (const { name, tab, panel, open } of LISTS) {
  // With a mouse a thread's actions stand beside it.
  if (size === 'desktop' && tab === 'Waiting') continue
  test.skipIf(!behaviour)(`${size}: the menu of ${name} is all there from its first frame, and stands in the screen`, async () => {
    const p = await f.page(size, {}, { ios: size === 'phone' })
    try {
      await p.route('**/client/usage/plans', (r) => r.fulfill({ json: { accounts: [login('casey', 62), { ...login('robin', 12), active: false, active_on: [] }] } }))
      await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines: [{ name: 'studio', online: true, waiting: 2, running: 0, failed: 0 }], sessions: [session('8009001', 'The gallery'), session('8009002', 'The map')], server_time_ms: Date.now() } }))
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await openDashboardTab(p, tab, size === 'phone')
      const row = p.locator(`${panel} ${open}`).first()
      await row.waitFor({ state: 'attached' })
      await p.waitForTimeout(600)
      await watch(p)
      if (tab === 'Waiting') { await row.focus(); await p.keyboard.press('Enter') } else if (size === 'phone') await row.tap(); else await row.click()
      await expect.poll(() => frames(p)).toBeGreaterThan(4)
      await p.evaluate((list) => {
        const line = document.createElement('p')
        line.style.height = '48px'
        document.querySelector(`${list} .panel-body`)!.prepend(line)
      }, panel)
      await expect.poll(() => frames(p)).toBeGreaterThan(40)
      const seen = await p.evaluate(() => (window as unknown as { seen: Seen[] }).seen), { width, height } = p.viewportSize()!
      expect(Math.min(...seen.map((s) => s.there)), 'how much of it is there').toBe(1)
      expect([...new Set(seen.map((s) => s.box))], 'the box it stands in').toEqual([`0,0,${width},${height}`])
    } finally { await p.context().close() }
  }, 60_000)
}
