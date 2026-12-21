// A row that goes while it holds the keyboard: its control goes with it, and the focus goes to the
// row's list (live-rows.ts), never to another row's control (a key still down would press it) and
// never to the page (the keyboard would start again from the top). A finger has no focus to lose:
// after a finger's press nothing is moved. row-gone-focus has the queue's rows and Agents' requests.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { waitFor } from './helpers.ts'
import { goneBy, where } from './gone-focus-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const desktop = () => f.page({ width: 1440, height: 900 }, { theme: 'dark' })
const runs = () => {
  const now = Date.now()
  return [
    { id: f.demo.thread.id, title: 'Render the cover', state: 'busy', projectId: 'alpha', project: 'alpha', machine: 'desktop', since: new Date(now - 60_000).toISOString(), runStartedAt: now - 60_000 },
    { id: f.demo.website.id, title: 'Build the preview', state: 'busy', projectId: 'alpha', project: 'alpha', machine: 'desktop', since: new Date(now - 90_000).toISOString(), runStartedAt: now - 90_000 },
  ]
}
const asks = () => {
  const since = new Date(Date.now() - 180_000).toISOString()
  return [
    { id: f.demo.thread.id, title: 'Review the cover', state: 'waiting', since, ask: { text: 'Which cover should we use?', messageId: '101' } },
    { id: f.demo.website.id, title: 'Publish the preview', state: 'waiting', since, ask: { text: 'Publish the preview now?', messageId: '102' } },
  ]
}
const fromBot = (route: string, method: string, body: unknown) =>
  fetch(`${f.hub.localUrl}${route}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const pin = (p: Page, id: string) => p.evaluate(async ([c, m]) => (await fetch(`/client/channels/${c}/pins/${m}`, { method: 'PUT' })).status, [f.demo.website.id, id])

test.skipIf(!ready)('Agents, Running: a run dismissed by the keyboard gives the focus to the list', async () => {
  const p = await desktop()
  try {
    await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines: [], sessions: runs(), server_time_ms: Date.now() } }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.agents-button').click()
    const rows = p.locator('.agents-panel .run-row')
    await rows.first().waitFor()
    await rows.first().hover()
    expect(await goneBy(p, rows.first().getByRole('button', { name: 'Dismiss' }), rows, 1)).toBe('list panel-body')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('the Dashboard: a run dismissed, and a request dismissed, by the keyboard give the focus to its list', async () => {
  const p = await desktop()
  try {
    await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines: [], sessions: [...runs(), ...asks().map((s, i) => ({ ...s, id: `${s.id}${i}` }))], server_time_ms: Date.now() } }))
    await f.go(p, '#/overview')
    const run = p.locator('.db-main .run-row')
    await run.first().waitFor()
    await run.first().hover()
    expect(await goneBy(p, run.first().getByRole('button', { name: 'Dismiss' }), run, 1)).toBe('list db-main')
    const ask = p.locator('.db-main .ov-item:not(.run-row)')
    await ask.first().hover()
    expect(await goneBy(p, ask.first().getByRole('button', { name: 'Dismiss' }), ask, 1)).toBe('list db-main')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('Scheduled: a message and a reminder cancelled by the keyboard give the focus to the list', async () => {
  const p = await desktop()
  try {
    const now = Date.now(), day = 86_400_000
    let schedules = [
      { id: '601', kind: 'message', channel_id: f.demo.website.id, status: 'pending', content: 'Send the preview', next_at: now + day, created_at: now },
      { id: '602', kind: 'message', channel_id: f.demo.website.id, status: 'pending', content: 'Send the notes', next_at: now + 2 * day, created_at: now },
      { id: '603', kind: 'reminder', channel_id: f.demo.website.id, status: 'pending', content: 'Check the cover', next_at: now + day, created_at: now },
      { id: '604', kind: 'reminder', channel_id: f.demo.website.id, status: 'pending', content: 'Check the notes', next_at: now + 2 * day, created_at: now },
    ]
    await p.route('**/client/schedules', (r) => r.fulfill({ json: { schedules } }))
    await p.route('**/client/schedules/*', (r) => {
      const id = r.request().url().split('/').pop()
      schedules = schedules.filter((s) => s.id !== id)
      return r.fulfill({ json: { cancelled: id } })
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await openDashboardTab(p, 'Scheduled')
    const messages = p.locator('.scheduled-list .reminder-row.scheduled')
    await messages.first().waitFor()
    await messages.first().hover()
    expect(await goneBy(p, messages.first().getByRole('button', { name: 'Cancel scheduled message' }), messages, 1)).toBe('list panel-body')
    const reminders = p.locator('.scheduled-list .reminder-row:not(.scheduled)')
    await reminders.first().hover()
    expect(await goneBy(p, reminders.first().getByRole('button', { name: 'Cancel reminder' }), reminders, 1)).toBe('list panel-body')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('Pinned messages: a pin taken off by the keyboard gives the focus to the list', async () => {
  const p = await desktop()
  try {
    const a = await f.demo.website.send('Pinned line alpha')
    const b = await f.demo.website.send('Pinned line beta')
    await f.go(p, `#/c/${f.demo.website.id}`)
    for (const m of [a, b]) expect(await pin(p, m.id)).toBeLessThan(300)
    await p.getByRole('button', { name: 'Pinned messages', exact: true }).click()
    const pins = p.locator('.pin')
    await expect.poll(() => pins.count()).toBe(2)
    await pins.first().hover()
    expect(await goneBy(p, pins.first().getByRole('button', { name: 'Unpin' }), pins, 1)).toBe('list panel-body')
  } finally { await p.context().close() }
}, 60_000)

// The chat's footer is the home of what comes and goes in it: an attachment, the reply being made, a snackbar.
const attach = async (p: Page, names: string[]) => {
  for (const name of names) await p.locator('.footer .composer input[type=file]').first().setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(`${name} bytes`) })
}

test.skipIf(!ready)('Mentions: a line dismissed by the keyboard gives the focus to the list', async () => {
  const p = await f.page('desktop', { mentionsDensity: 'all', theme: 'dark' })
  try {
    await f.demo.website.send(`<@${f.owner}> Check the alpha draft`)
    await f.demo.website.send(`<@${f.owner}> Check the beta draft`)
    await f.go(p, '#/inbox')
    const rows = p.locator('.mentions-page .cm-row')
    await rows.first().waitFor()
    const n = await rows.count()
    const line = p.locator('.mentions-page .cm-row', { hasText: 'Check the alpha draft' })
    await line.hover()
    expect(await goneBy(p, line.getByRole('button', { name: 'Dismiss', exact: true }), rows, n - 1)).toBe('list panel-body')
  } finally { await p.context().close() }
}, 60_000)

// A banner over the app has nothing around it that stays: the keyboard goes back where it came from.

test.skipIf(!ready)('the queue: Merge pressed by the keyboard, and the merged queue offers none, gives the focus to the queue', async () => {
  const t = await f.demo.kimaki.threads.create({ name: 'Merge here' })
  await t.send('Batch 1 is in.')
  expect((await fromBot('/hub/hello', 'POST', { features: ['delivery'] })).status).toBe(200)
  await waitFor(() => f.hub.sessions.summaryOf(t.id)?.sendChoice === true)
  const report = async (seq: number, ids: number[]) => {
    const from = { kind: 'agent', name: 'Relay (Bridge)' }
    expect((await fromBot(`/hub/queues/${t.id}`, 'PUT', { seq, merge_auto: false, left: [], sleep: null, items: ids.map((n) => ({ id: `q-${n}`, from, text: `Queued line ${n}`, queuedAt: Date.now() - (300 - n) * 1000 })) })).status).toBe(200)
    await f.hub.events.flush()
  }
  await report(1, [1, 2, 3])
  const p = await desktop()
  try {
    p.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/queue/actions')) void report(2, [9]) })
    await f.go(p, `#/c/${t.id}`)
    await p.locator('.chat-history .message').last().waitFor()
    await p.locator('.send-strip .strip-count').click()
    const merge = p.locator('.wait-panel[data-open] .queue-merge')
    await merge.waitFor()
    expect(await goneBy(p, merge, merge, 0)).toBe('list wait-panel')
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)("a phone's jobs: Cancel Job chosen by the keyboard from a row's Actions gives the focus to the queue", async () => {
  const t = await f.demo.kimaki.threads.create({ name: 'Cancel checks' })
  const message = await t.send('Review files')
  expect((await fromBot(`/hub/jobs/${t.id}/review`, 'PUT', { label: 'Review files', message_id: message.id, run_id: `review_${message.id}`, at: 1, value: 7, max: 16, cancellable: true })).status).toBe(200)
  const p = await f.page('phone', { theme: 'dark' }, { touch: true })
  try {
    await f.go(p, `#/c/${t.id}`)
    await p.locator(`#m-${message.id} .job-card`).waitFor()
    await p.locator('.strip-count').click()
    const list = p.locator('.waiting-jobs')
    await list.waitFor()
    await list.getByRole('button', { name: /^Actions for / }).first().focus()
    await p.keyboard.press('Enter')
    const stop = p.locator('.sheet[role=menu]').getByRole('menuitem', { name: 'Cancel Job', exact: true })
    const rows = list.locator('.hold-row[data-hold]')
    // Cancel Job asks first (quick-marks: a costly action that cannot be undone): the keyboard answers the
    // question too, and the focus goes to the queue all the same.
    await stop.focus()
    await p.keyboard.press('Enter')
    const yes = p.locator('.sheet.confirm').getByRole('menuitem', { name: 'Cancel Job', exact: true })
    expect(await goneBy(p, yes, rows, 0)).toBe('list wait-panel')
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)("a phone: a request answered by a finger's tap on its choice moves no focus and shows no ring", async () => {
  const p = await f.page('phone', { theme: 'dark' })
  try {
    const since = new Date(Date.now() - 180_000).toISOString()
    const sessions = [
      { id: f.demo.thread.id, title: 'Pick the cover', state: 'waiting', since, ask: { text: 'Which cover?', messageId: '111', choices: [{ customId: 'alpha', label: 'Alpha', style: 1 }, { customId: 'beta', label: 'Beta', style: 2 }] } },
      { id: f.demo.website.id, title: 'Publish the preview', state: 'waiting', since, ask: { text: 'Publish the preview now?', messageId: '112' } },
    ]
    await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines: [], sessions, server_time_ms: Date.now() } }))
    await p.route('**/client/interactions', (r) => r.fulfill({ json: { acknowledged: true, type: 6 } }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel > .agents-button').tap()
    await p.locator('.agents-panel').getByRole('tab', { name: /^Waiting/ }).tap()
    const rows = p.locator('.agents-panel .ov-item')
    await expect.poll(() => rows.count()).toBe(2)
    await rows.first().getByRole('button', { name: 'Alpha', exact: true }).tap()
    await expect.poll(() => rows.count()).toBe(1)
    await p.waitForTimeout(150)
    expect(await where(p)).not.toMatch(/^list /)
    expect(await p.locator('[data-row-focus]').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
