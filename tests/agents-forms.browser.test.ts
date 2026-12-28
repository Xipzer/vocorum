// The forms agents left beside their threads, in Agents under Waiting and in the Inbox. A thread is one row and one in every count (the
// button, the tab, the head of the list), whatever waits in it. Before, the forms were easy to miss.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { waitFor } from './helpers.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold, work: ThreadChannel
const hub = (thread: string, path: string, method: string, body: string, headers: Record<string, string> = {}) =>
  fetch(`${f.hub.localUrl}/hub/workspace/${thread}/items/${path}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json', ...headers }, body })
    .then(async (r) => { if (!r.ok) throw new Error(`${r.status} ${await r.text()}`) })
const put = (thread: string, id: string, title: string, ...asks: string[]) => hub(thread, id, 'PUT', JSON.stringify({ title, sections: [{ title: 'Needs you', items: asks.map((a) => ({ id: a, title: `Question ${a}`, choices: [{ label: 'Yes' }, { label: 'No' }] })) }] }), { 'x-ws-kind': 'briefing' })
const settle = (id: string, state: 'open' | 'closed') => hub(work.id, `${id}/form`, 'POST', JSON.stringify({ state }))

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Fence and gate' })
  await work.send('Measured the fence.')
  await waitFor(() => f.hub.sessions.summaryOf(work.id)?.machine)
  await put(work.id, 'gate', 'The gate', 'one', 'two', 'three')
  await put(work.id, 'posts', 'The posts', 'one')
  // This one's agent waits for an answer too.
  await put(f.demo.thread.id, 'colours', 'The colours', 'one', 'two')
}, 120_000)
afterAll(async () => { await f?.stop() })

const rows = (p: Page) => p.locator('.agents-panel :is(.ov-item, .run-row)')
const row = (p: Page, title: string) => rows(p).filter({ has: p.locator('.ov-title', { hasText: title }) })
const forms = (r: ReturnType<typeof row>) => r.locator('.ov-form').evaluateAll((all) => all.map((el) => el.textContent!.replace(/\s+/g, ' ').trim()))
const counts = (p: Page) => p.evaluate(() => {
  const n = (s: string) => Number(document.querySelector(s)?.textContent || 0)
  return { button: n('.agents-button .count-badge'), tab: n('.agents-panel [role=tab] .count-badge'), head: n('.agents-panel .ov-section h3 .num'), rows: document.querySelectorAll('.agents-panel :is(.ov-item, .run-row)').length }
})
const all = (n: number) => ({ button: n, tab: n, head: n, rows: n })

for (const [name, size, touch] of [['desktop', { width: 1440, height: 900 }, false], ['iPad', { width: 1180, height: 820 }, true], ['phone', { width: 390, height: 844 }, true]] as const)
  test.skipIf(!behaviour)(`${name}: each form is a row and is counted; dismissed it goes, Undo brings it back, and it opens where it is answered`, async () => {
    const p = await f.page(size, { theme: 'dark' }, touch ? { touch: true, ios: true } : {})
    try {
      if (engine === 'webkit') await pairedEvents(f, p)
      const from = name === 'phone' ? '#/channels' : `#/c/${f.demo.website.id}`
      await f.go(p, from)
      await openDashboardTab(p, 'Waiting', touch)
      const fence = row(p, 'Fence and gate'), asking = rows(p).filter({ hasText: 'The colours' })
      await fence.waitFor()
      const n = await rows(p).count()
      await expect.poll(() => counts(p)).toEqual(all(n))
      expect(n).toBeGreaterThan(1)
      expect(await forms(fence)).toEqual(['The gate 3 questions', 'The posts 1 question'])
      expect(await fence.locator('.ov-open').count()).toBe(0)
      // A question and a form in one thread: one row, and each is answered from its own line.
      expect(await asking.count()).toBe(1)
      expect(await asking.locator('.ov-open, .ov-choices').count()).toBe(1)
      expect(await forms(asking)).toEqual(['The colours 2 questions'])
      if (process.env['LOOK']) { await p.waitForTimeout(500); await p.screenshot({ path: `${process.env['LOOK']}/forms-${name}-${engine}.png` }) }
      // Dismissed, with Undo; a finger's Dismiss is the row's quick button.
      if (!touch) await fence.hover()
      const dismiss = fence.getByRole('button', { name: 'Dismiss' }).filter({ visible: true }).first()
      await (touch ? dismiss.tap() : dismiss.click())
      await expect.poll(() => counts(p)).toEqual(all(n - 1))
      const undo = p.locator('.agents-panel .cm-toast').getByRole('button', { name: 'Undo' })
      await (touch ? undo.tap() : undo.click())
      await expect.poll(() => counts(p)).toEqual(all(n))
      await expect.poll(() => forms(fence)).toEqual(['The gate 3 questions', 'The posts 1 question'])
      // Its agent takes one back: the row stays for the other.
      await settle('posts', 'closed')
      await expect.poll(() => forms(fence)).toEqual(['The gate 3 questions'])
      expect(await counts(p)).toEqual(all(n))
      await settle('posts', 'open')
      await expect.poll(() => forms(fence)).toHaveLength(2)
      // It opens its thread with the form; the list is away, and Back is where he was.
      const open = fence.locator('.ov-form', { hasText: 'The gate' })
      await (touch ? open.tap() : open.click())
      await expect.poll(() => p.locator('.wsp-title .look-name').innerText().catch(() => '')).toBe('The gate')
      expect(await p.evaluate(() => location.hash)).toContain(work.id)
      await p.locator('.agents-panel').waitFor({ state: 'detached' })
      for (let i = 0; i < 3 && !(await p.evaluate(() => location.hash)).startsWith(from); i++) { await p.evaluate(() => history.back()); await p.waitForTimeout(600) }
      expect(await p.evaluate(() => location.hash)).toBe(from)
    } finally { await p.context().close() }
  }, 90_000)

// The Inbox draws the same list: a form was only in Agents, so whoever looked at the bell missed it.
for (const [name, size, touch] of [['desktop', { width: 1440, height: 900 }, false], ['iPad', { width: 1180, height: 820 }, true], ['phone', { width: 390, height: 844 }, true]] as const)
  test.skipIf(!behaviour)(`${name}: a form stands in the Inbox too; removed there Undo brings it back, sent it goes, and it opens where it is answered`, async () => {
    const p = await f.page(size, { theme: 'dark' }, touch ? { touch: true, ios: true } : {})
    try {
      if (engine === 'webkit') await pairedEvents(f, p)
      await f.go(p, name === 'phone' ? '#/channels' : `#/c/${f.demo.website.id}`)
      const press = (l: ReturnType<Page['locator']>) => touch ? l.tap() : l.click()
      const badges = () => p.evaluate(() => ['.agents-button', '.inbox-button'].map((s) => document.querySelector(`${s} .count-badge`)?.textContent ?? ''))
      const before = await expect.poll(badges).not.toEqual(['', '']).then(badges)
      await press(p.locator('.inbox-button').first())
      const inbox = p.locator('.inbox-panel')
      // A finger's Notifications say each form by itself; a computer's Inbox has the thread's card, with its forms on it.
      const form = (title: string) => inbox.locator(touch ? '.notif' : '.need-card').filter({ hasText: title })
      await form('The gate').waitFor()
      const words = (await form('The gate').innerText()).replace(/\s+/g, ' ').trim()
      if (touch) expect(words).toMatch(/\bWorkstation has 3 questions for you in Fence and gate: .* The gate$/)
      else expect(words).toMatch(/^Fence and gate .+Workstation (The gate 3 questions The posts 1 question|The posts 1 question The gate 3 questions)$/)
      for (const title of ['The posts', 'The colours']) expect(await form(title).count()).toBe(1)
      // What waits is counted where it belongs, once: the bell does not count it again.
      expect(await badges()).toEqual(before)
      if (process.env['LOOK']) { await p.waitForTimeout(500); await p.screenshot({ path: `${process.env['LOOK']}/inbox-forms-${name}-${engine}.png` }) }
      if (!touch) { await form('The gate').hover(); await form('The gate').getByRole('button', { name: /^Dismiss/ }).click() }
      else {
        const face = form('The gate').locator('.notif-open'), b = (await face.boundingBox())!
        if (engine === 'chromium') {
          const cdp = await p.context().newCDPSession(p)
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + 120, y: b.y + 20 }] })
          await p.waitForTimeout(700)
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        } else await face.dispatchEvent('contextmenu')
        const items = p.locator('.sheet-layer .sheet-item')
        await items.first().waitFor()
        expect((await items.allInnerTexts()).map((t) => t.trim())).toEqual(['Remove Notification', 'Copy Text', 'Open'])
        await items.first().tap()
      }
      await form('The gate').waitFor({ state: 'detached' })
      // Out of the list, not answered: Agents counts it still.
      expect(await badges()).toEqual(before)
      await press(inbox.locator('.cm-toast').getByRole('button', { name: 'Undo' }))
      await form('The gate').waitFor()
      await settle('posts', 'closed')
      await form('The posts').waitFor({ state: 'detached' })
      await form('The gate').waitFor()
      await settle('posts', 'open')
      await form('The posts').waitFor()
      await press(form('The gate').locator(touch ? '.notif-open' : '.ov-form', touch ? {} : { hasText: 'The gate' }))
      await expect.poll(() => p.locator('.wsp-title .look-name').innerText().catch(() => '')).toBe('The gate')
      expect(await p.evaluate(() => location.hash)).toContain(work.id)
      await inbox.waitFor({ state: 'detached' })
    } finally { await p.context().close() }
  }, 90_000)

test.skipIf(!behaviour)('a dismissal the hub refuses brings the form back and says so', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await p.route('**/workspace/gate/form', (r) => r.fulfill({ status: 503, json: { message: 'no' } }))
    await f.go(p, `#/c/${f.demo.website.id}`)
    await openDashboardTab(p, 'Waiting')
    await row(p, 'Fence and gate').hover()
    await row(p, 'Fence and gate').getByRole('button', { name: 'Dismiss' }).click()
    await p.locator('.snackbar[role=alert]').waitFor()
    await expect.poll(() => forms(row(p, 'Fence and gate'))).toContain('The gate 3 questions')
  } finally { await p.context().close() }
}, 60_000)
