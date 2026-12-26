// The same three popouts hang from the title bar in the app and open upwards from
// the user bar in a browser. Exercise a real list, including its last row, in each.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await f.demo.website.send(`<@${f.owner}> Please review the homepage.`)
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

async function lists(p: Page) {
  const rows = Array.from({ length: 24 }, (_, i) => i + 1)
  const now = new Date().toISOString()
  await p.route('**/client/inbox', async route => {
    const response = await route.fetch()
    const { mentions: [m] } = await response.json()
    // Inbox groups mentions by chat and shows at most three per group.
    const content = rows.map(n => `Review draft ${n}`).join('\n\n')
    await route.fulfill({ json: { mentions: [1, 2, 3].map(n => ({ ...m, message: { ...m.message, id: `12345678901234567${n}`, content } })) } })
  })
  await p.route('**/client/routines', r => r.fulfill({ json: { machines: [{ machine: 'workstation', updated_at: Date.now(), routines: rows.map(n => ({
    id: `r${n}`, prompt: `Check report ${n}`, schedule: 'Every morning at 9', channel_id: f.demo.kimaki.id, thread_id: null, agent: 'build', model: null, next_run: now, status: 'active',
  })) }] } }))
  await p.route('**/client/services', r => r.fulfill({ json: { available: true, services: rows.map(n => ({
    unit: `preview-${n}.service`, kind: 'service', status: 'running', sub: 'running', description: `Preview ${n}`, threads: [], since: now, restarts: 0, enabled: true, transient: false,
  })) } }))
}

const tall = { width: 1920, height: 1080 }
const small = { width: 1040, height: 420 }
const box = async (el: Locator) => (await el.boundingBox())!
const panels = [
  ['inbox', 'Bookmarks', 'Mentions', '.mention-row'],
  ['agents', 'Failed', 'Scheduled', '.routine'],
  ['machines', 'Usage', 'Services', '.service-row'],
] as const

for (const windows of [true, false]) {
  test.skipIf(!ready)(`${windows ? 'title bar' : 'browser'}: dropdowns fit the tab and only the list scrolls, even after resizing`, async () => {
    const p = await f.page(tall, {}, { windows })
    try {
      await lists(p)
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      for (const [kind, empty, list, row] of panels) {
        await p.locator(`.${kind}-button`).click()
        const panel = p.locator(`.${kind}-panel.popout`)
        const body = panel.locator(':scope > .panel-body')
        const head = panel.locator(':scope > .panel-head')
        const tabs = panel.locator(':scope > :is(.dashboard-tabs, .inbox-tabs)')
        const select = async (name: string) => tabs.getByRole('tab', { name, exact: true }).click()
        await select(list)
        await body.locator(row).nth(2).waitFor()
        expect((await box(panel)).height).toBe(800)
        await p.setViewportSize(small)
        const bar = await box(p.locator(windows ? '.titlebar' : '.user-panel'))
        const edge = windows ? bar.y + bar.height + 3 : bar.y
        const room = windows ? small.height - edge - 16 : Math.round(edge - 16)
        await expect.poll(async () => (await box(panel)).height).toBe(room)
        const frame = await box(panel)
        expect(frame.width).toBe(562)
        expect(frame.y).toBe(windows ? edge : 8)
        const pinned = [await box(head), await box(tabs)]
        await body.evaluate(el => { el.scrollTop = el.scrollHeight })
        expect(await body.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
        expect([await box(head), await box(tabs)]).toEqual(pinned)
        const last = await box(body.locator(row).last())
        expect(last.y + last.height).toBeLessThanOrEqual(frame.y + frame.height)
        await p.setViewportSize(tall)
        await expect.poll(async () => (await box(panel)).height).toBe(800)
        await select(empty)
        await body.locator('.empty').waitFor()
        const short = await box(panel)
        expect(short.width).toBe(562)
        // It hangs from its foot: from a press on it gets no lower, or its tabs would go from under the press.
        expect(short.height).toBe(800)
        expect(await body.evaluate(el => el.scrollHeight - el.clientHeight)).toBe(0)
        await select(list)
        await expect.poll(async () => (await box(panel)).height).toBe(800)
        await p.keyboard.press('Escape')
        await panel.waitFor({ state: 'detached' })
      }
    } finally { await p.context().close() }
  }, 60_000)
}
