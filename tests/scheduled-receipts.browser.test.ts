// Agents > Scheduled. Every schedule read and write is intercepted. The
// socket carries synthetic changes from a second window while DELETE waits.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { hubPaths, initHub } from '../src/config.ts'
import type { Schedule } from '../web/src/api.ts'
import { chrome } from './fixture-kit.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { visit } from './helpers.ts'

const webDir = process.env['FOLD_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const ready = chrome && fs.existsSync(path.join(webDir, 'index.html'))
let browser: Browser, hub: Hub, origin: string, root: string
beforeAll(async () => {
  if (!ready) return
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-scheduled-client-'))
  const paths = hubPaths(root)
  const config = initHub(paths, { tailscaleLogin: null, localAccess: 'open' })
  hub = new Hub({ paths, config, port: 0, extensions: [], webDir })
  await hub.start()
  origin = `http://localhost:${hub.port}`
  browser = await chromium.launch({ executablePath: chrome })
}, 60_000)
afterAll(async () => {
  await browser?.close()
  await hub?.stop()
  if (root) fs.rmSync(root, { recursive: true, force: true })
})

const hour = 3600_000
const posted = 'Not cancelled: already posted.'
async function fixture(theme: string, repeat = false) {
  const p = await browser.newPage({ baseURL: origin, reducedMotion: 'reduce', serviceWorkers: 'block' })
  p.setDefaultTimeout(15_000)
  await p.addInitScript(t => localStorage.setItem('theme', t), theme)
  await p.request.post('/client/auth/local', { headers: { origin }, data: {} })
  const state = await (await p.request.get('/client/state')).json()
  const channel = state.channels.find((c: { name: string }) => c.name === 'general').id as string
  const now = Date.now()
  const target: Schedule = { kind: 'message', id: '701', channel_id: channel, message_id: null, content: 'Matching text', cron: repeat ? '0 * * * *' : null,
    created_at: now, next_at: now + hour, status: 'pending', last_run_at: null, last_result: null }
  const neighbour = { ...target, id: '702', cron: null, next_at: now + 2 * hour }
  const done: Schedule = { ...target, status: 'done', next_at: null, last_run_at: now + hour, last_result: 'posted 800' }
  let snapshot = target, reads = 0
  const writes: string[] = []
  const entered = Promise.withResolvers<void>()
  const held = Promise.withResolvers<{ status: number; json: object }>()
  await p.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/client/schedules' && request.method() === 'GET') {
      reads++
      return route.fulfill({ json: { schedules: [snapshot, neighbour] } })
    }
    if (url.pathname.startsWith('/client/schedules/')) {
      writes.push(`${request.method()} ${url.pathname}`)
      entered.resolve()
      return route.fulfill(writes.length === 1 ? await held.promise : { json: { cancelled: target.id } })
    }
    if (url.pathname === '/client/overview') return route.fulfill({ json: { sessions: [], machines: [] } })
    if (url.pathname === '/client/services') return route.fulfill({ json: { services: [], available: false } })
    if (url.pathname === '/client/routines') return route.fulfill({ json: { machines: [] } })
    if (!['GET', 'HEAD'].includes(request.method())) return route.fulfill({ json: {} })
    return route.continue()
  })
  await visit(p, `${origin}/#/c/${channel}`)
  await p.locator('.agents-button').waitFor({ timeout: 15_000 })
  const panel = await openDashboardTab(p, 'Scheduled')
  const rows = panel.locator('.scheduled-list .reminder-row.scheduled')
  const cancel = rows.first().getByRole('button', { name: 'Cancel scheduled message' })
  await rows.nth(1).waitFor()
  await rows.first().hover()
  const initial = reads
  const response = p.waitForResponse(r => r.request().method() === 'DELETE' && r.url().endsWith('/client/schedules/701'))
  await cancel.click()
  await entered.promise
  const settle = () => p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const reply = async (status = 200, json: object = { cancelled: '701' }) => {
    held.resolve({ status, json })
    await (await response).finished()
    await settle()
  }
  const update = (row: Schedule, event = true) => {
    snapshot = row
    if (event) hub.events.send('SCHEDULE_UPDATE', row)
  }
  const check = async (attempts = 1, extraReads = 0) => {
    expect(writes).toEqual(Array(attempts).fill('DELETE /client/schedules/701'))
    expect(reads - initial).toBe(extraReads)
    expect(await rows.locator(`time[datetime="${new Date(neighbour.next_at).toISOString()}"]`).count()).toBe(1)
    expect(await panel.getByText(/cancelled/i).count()).toBe(0)
  }
  const close = async () => { held.resolve({ status: 503, json: {} }); await p.close() }
  return { p, panel, rows, cancel, target, done, now, update, reply, check, close, settle }
}

for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!ready)(`Scheduled: delayed success cannot remove a moved occurrence (${theme})`, async () => {
    const f = await fixture(theme)
    try {
      const moved = f.now + 4 * hour
      f.update({ ...f.target, next_at: moved })
      const latest = f.rows.locator(`time[datetime="${new Date(moved).toISOString()}"]`)
      await latest.waitFor()
      await f.reply()
      expect(await latest.count()).toBe(1)
      await f.check()
    } finally { await f.close() }
  }, 15_000)

  test.skipIf(!ready)(`Scheduled: a newer failure wins over a stale cancellation error (${theme})`, async () => {
    const f = await fixture(theme)
    try {
      f.update({ ...f.done, status: 'failed', last_result: 'Delivery was refused' })
      await f.rows.getByText('Delivery was refused').waitFor()
      await f.reply(404, { error: posted })
      expect(await f.panel.getByText(posted).count()).toBe(0)
      expect(await f.rows.getByText('Delivery was refused').count()).toBe(1)
      await f.check()
    } finally { await f.close() }
  }, 15_000)

  test.skipIf(!ready)(`Scheduled: posted receipt survives an older response and a Dashboard tab switch (${theme})`, async () => {
    const f = await fixture(theme)
    try {
      await f.panel.getByRole('tab', { name: 'Running' }).click()
      f.update(f.done)
      await openDashboardTab(f.p, 'Scheduled')
      await f.rows.first().waitFor()
      await expect.poll(() => f.rows.count()).toBe(1)
      await f.reply(503, { error: 'Old response' })
      expect(await f.p.getByRole('alert').getByText(/already (been )?posted/i).count()).toBe(1)
      expect(await f.p.getByText('Old response').count()).toBe(0)
      await f.check()
    } finally { await f.close() }
  }, 15_000)

  test.skipIf(!ready)(`Scheduled: keep the next repeat and distinguish the occurrence already posted (${theme})`, async () => {
    const f = await fixture(theme, true)
    try {
      f.update({ ...f.done, status: 'pending', next_at: f.now + 3 * hour })
      await f.rows.last().locator('.reminder-when').waitFor()
      await expect.poll(() => f.rows.first().locator('time').count()).toBe(1)
      await f.reply()
      expect(await f.rows.count()).toBe(2)
      expect(await f.p.getByRole('alert').getByText(/already (been )?posted/i).count()).toBe(1)
      await f.check()
    } finally { await f.close() }
  }, 15_000)

  test.skipIf(!ready)(`Scheduled: repeated presses and remounts still issue one DELETE (${theme})`, async () => {
    const f = await fixture(theme)
    try {
      await f.cancel.evaluate(el => (el as HTMLButtonElement).click())
      await f.panel.getByRole('tab', { name: 'Running' }).click()
      await openDashboardTab(f.p, 'Scheduled')
      await f.rows.first().hover()
      await f.cancel.evaluate(el => (el as HTMLButtonElement).click())
      await f.reply()
      await f.check()
      expect(await f.rows.count()).toBe(1)
    } finally { await f.close() }
  }, 15_000)

  test.skipIf(!ready)(`Scheduled: without a socket receipt reconcile a conflict once (${theme})`, async () => {
    const f = await fixture(theme)
    try {
      f.update(f.done, false)
      await f.reply(404, { error: posted })
      await expect.poll(() => f.rows.count(), { timeout: 1000 }).toBe(1)
      expect(await f.p.getByRole('alert').getByText(/already (been )?posted/i).count()).toBe(1)
      await f.check(1, 1)
    } finally { await f.close() }
  }, 15_000)

  test.skipIf(!ready)(`Scheduled: a genuine refusal leaves an explicit retry on just that row (${theme})`, async () => {
    const f = await fixture(theme)
    try {
      await f.reply(503, { error: 'Could not reach the hub' })
      await f.panel.getByText('Could not reach the hub').waitFor()
      expect(await f.rows.count()).toBe(2)
      await f.cancel.click()
      await expect.poll(() => f.rows.count()).toBe(1)
      expect(await f.panel.getByText('Could not reach the hub').count()).toBe(0)
      await f.check(2)
    } finally { await f.close() }
  }, 15_000)
}
