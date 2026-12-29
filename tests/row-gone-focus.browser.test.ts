// A row removed by the keyboard: its button goes with it, and the focus goes to the row's list
// (live-rows.ts), on a desktop as on touch. Never to another row's button (a key still down would press
// it), and never to the page (the keyboard would start again from the top). The cases: a queued
// message's Remove, and a waiting request's Dismiss in Agents, both a desktop row's own button.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

// Where the keyboard is: the page, a list that took the focus of a row gone, or a control (by its name).
const where = (p: Page) => p.evaluate(() => {
  const a = document.activeElement as HTMLElement | null
  if (!a || a === document.body) return 'page'
  return a.matches('[data-live-rows]') ? `list ${a.className.split(' ')[0]}` : `control ${a.getAttribute('aria-label') ?? a.textContent?.trim().slice(0, 30) ?? ''}`
})
const fromBot = (route: string, method: string, body: unknown) =>
  fetch(`${f.hub.localUrl}${route}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })

test.skipIf(!ready)('a queued message removed by the keyboard: the focus goes to the queue\'s list, and Tab goes on from there', async () => {
  const t = await f.demo.kimaki.threads.create({ name: 'Row gone' })
  await t.send('Batch 1 is in.')
  expect((await fromBot('/hub/hello', 'POST', { features: ['delivery'] })).status).toBe(200)
  await waitFor(() => f.hub.sessions.summaryOf(t.id)?.sendChoice === true)
  const report = async (seq: number, ids: number[]) => {
    const from = { kind: 'agent', name: 'Relay (Bridge)' }
    expect((await fromBot(`/hub/queues/${t.id}`, 'PUT', { seq, merge_auto: false, left: [], sleep: null, items: ids.map((n) => ({ id: `q-${n}`, from, text: `Queued line ${n}`, queuedAt: Date.now() - (300 - n) * 1000 })) })).status).toBe(200)
    await f.hub.events.flush()
  }
  await report(1, [1, 2, 3, 4, 5])
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    // The agent does as asked: the message leaves its queue.
    let gone = false
    p.on('request', (r) => { if (!gone && r.method() === 'POST' && r.url().endsWith('/queue/actions')) { gone = true; void report(2, [1, 3, 4, 5]) } })
    await f.go(p, `#/c/${t.id}`)
    await p.locator('.chat-history .message').last().waitFor()
    await p.locator('.send-strip .strip-count').click()
    const rows = p.locator('.wait-panel[data-open] .queue-row')
    await rows.first().waitFor()
    await rows.nth(1).hover()
    await rows.nth(1).locator('button[aria-label=Remove]').focus()
    await p.keyboard.press('Enter')
    // What another agent asked for goes only after a question; an Enter from the first moment on may be meant for the button.
    await p.getByRole('alertdialog').waitFor()
    await p.waitForTimeout(400)
    await p.keyboard.press('Enter')
    await expect.poll(() => rows.count()).toBe(4)
    await expect.poll(() => where(p)).toBe('list queue-rows')
    // From the list the keyboard goes on into its rows.
    await p.keyboard.press('Tab')
    expect(await p.evaluate(() => { const a = document.activeElement; return Boolean(a && !a.matches('[data-live-rows]') && a.closest('.queue-rows')) })).toBe(true)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('a waiting request dismissed by the keyboard in Agents: the focus goes to the list of requests', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    const since = new Date(Date.now() - 180_000).toISOString()
    const sessions = [
      { id: f.demo.thread.id, title: 'Review the cover', state: 'waiting', since, ask: { text: 'Which cover should we use?', messageId: '101' } },
      { id: f.demo.website.id, title: 'Publish the preview', state: 'waiting', since, ask: { text: 'Publish the preview now?', messageId: '102' } },
    ]
    await p.route('**/client/overview', (r) => r.fulfill({ json: { machines: [], sessions } }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.agents-button').click()
    const panel = p.locator('.agents-panel')
    const review = panel.locator('.ov-item', { hasText: 'Review the cover' })
    await review.getByRole('button', { name: 'Dismiss' }).focus()
    await p.keyboard.press('Enter')
    await expect.poll(() => panel.locator('.ov-item').count()).toBe(1)
    await expect.poll(() => where(p)).toBe('list panel-body')
  } finally { await p.context().close() }
}, 90_000)
