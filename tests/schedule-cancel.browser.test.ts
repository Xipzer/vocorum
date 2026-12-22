// Cancel from Agents while the hub has selected a due post. Hold either the
// eligibility read or the acknowledgement of a real, durable local message.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { chromium, type Browser } from 'playwright-core'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { Hub } from '../src/hub.ts'
import { hubPaths, initHub } from '../src/config.ts'
import type { Viewer } from '../src/client-api.ts'
import type { Schedule } from '../src/schedules.ts'
import { visit } from './helpers.ts'
import { chrome } from './fixture-kit.ts'
import { openDashboardTab } from './dashboard-tab.ts'

const webDir = process.env['FOLD_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const ready = chrome && fs.existsSync(path.join(webDir, 'index.html'))
const day = 86_400_000
let browser: Browser
beforeAll(async () => { if (ready) browser = await chromium.launch({ executablePath: chrome }) }, 60_000)
afterAll(async () => { await browser?.close() })

async function fixture(repeat: boolean) {
  // An empty temporary hub, no bot, no machine, no paired devices.
  const paths = hubPaths(fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-due-')))
  const config = initHub(paths, { tailscaleLogin: null, localAccess: 'open' })
  const hub = new Hub({ paths, config, port: 0, extensions: [], webDir })
  await hub.start()
  const origin = `http://localhost:${hub.port}`
  const page = await browser.newPage({ baseURL: origin, reducedMotion: 'reduce', serviceWorkers: 'block' })
  const owner = page.request
  expect((await owner.post('/client/auth/local', { headers: { origin }, data: {} })).ok()).toBe(true)
  const state = await (await owner.get('/client/state')).json()
  const channel = state.channels.find((c: { name: string }) => c.name === 'general').id as string
  const content = 'Same scheduled text'
  const make = async (time: { at: number } | { cron: string }): Promise<Schedule> => {
    const response = await owner.post('/client/schedules', { headers: { origin }, data: { kind: 'message', channel_id: channel, content, ...time } })
    expect(response.ok()).toBe(true)
    return response.json()
  }
  const schedule = await make(repeat ? { cron: `0 12 * * ${new Date(Date.now() + 2 * day).getUTCDay()}` } : { at: Date.now() + day })
  const due = schedule.next_at!, route = `/client/schedules/${schedule.id}`
  const neighbour = await make({ at: due + 9 * day })
  const list = async (): Promise<Schedule[]> => (await (await owner.get('/client/schedules')).json()).schedules
  const row = async () => (await hub.store.db.execute({ sql: 'SELECT status, next_at, last_run_at, last_result FROM schedules WHERE id = ?', args: [schedule.id] })).rows[0]!
  const delivered = () => hub.twin.prisma.message.findMany({ where: { authorId: config.ownerUserId, channelId: channel, content }, select: { id: true } })
  const receipt = () => hub.twin.sentBefore({ channelId: channel, authorId: config.ownerUserId,
    nonce: createHash('sha256').update(`${schedule.id}\0${due}`).digest('base64url').slice(0, 25) })
  const close = async () => { vi.restoreAllMocks(); await page.close(); await hub.stop(); fs.rmSync(paths.root, { recursive: true, force: true }) }
  return { hub, owner, page, origin, channel, schedule, due, route, neighbour, list, row, delivered, receipt, close }
}

for (const keepAnother of [false, true]) test.skipIf(!ready)(`a device is revoked while a repeat becomes due, another device ${keepAnother ? 'present' : 'absent'}`, async () => {
  const { hub, due, delivered, row, receipt, close } = await fixture(true)
  const reached = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  let run: Promise<void> | undefined
  try {
    const devices = hub.store.listDevices.bind(hub.store)
    const original = (await devices()).filter(d => !d.revokedAt)
    expect(original.length).toBeGreaterThan(0)
    vi.spyOn(hub.store, 'listDevices').mockImplementationOnce(async () => {
      const snapshot = await devices()
      reached.resolve()
      await release.promise
      return snapshot
    })
    run = hub.schedules.runDue(due)
    await reached.promise
    if (keepAnother) await hub.store.createDevice('Second fixture device')
    // Another person's device must never authorise this owner's post.
    await hub.store.createDevice('Different fixture viewer', '903')
    for (const d of original) await hub.store.revokeDevice(d.id)
    release.resolve()
    await run
    await hub.schedules.runDue(due)
    expect(await delivered()).toHaveLength(keepAnother ? 1 : 0)
    if (keepAnother) {
      expect(await receipt()).toBe((await delivered())[0]!.id)
      expect(await row()).toMatchObject({ status: 'pending', next_at: due + 7 * day })
    } else {
      expect(await receipt()).toBeFalsy()
      expect(await row()).toMatchObject({ status: 'failed', next_at: null, last_result: 'No signed-in device' })
    }
  } finally { release.resolve(); await run; await close() }
}, 30_000)

for (const repeat of [false, true]) for (const posted of [false, true]) {
  test.skipIf(!ready)(`Agents: ${posted ? 'post' : 'cancel'} first, ${repeat ? 'recurring' : 'one-off'}; durable delivery and retry`, async () => {
    const { hub, owner, page, origin, channel, schedule, due, route, neighbour, list, row, delivered, receipt, close } = await fixture(repeat)
    const reached = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), cancelling = Promise.withResolvers<void>()
    let run: Promise<void> | undefined
    try {
      await page.route('**/*', r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort())
      await page.addInitScript(dark => localStorage.setItem('theme', dark ? 'dark' : 'vocorum'), repeat)
      page.setDefaultTimeout(5000)
      await visit(page, `${origin}/#/c/${channel}`)
      await page.locator('.agents-button').waitFor()
      await openDashboardTab(page, 'Scheduled')
      const rows = page.locator('.scheduled-list .reminder-row.scheduled')
      await rows.nth(1).waitFor()
      await rows.first().hover()
      const cancel = rows.first().getByRole('button', { name: 'Cancel scheduled message' })
      const handle = hub.schedules.handleClient.bind(hub.schedules)
      vi.spyOn(hub.schedules, 'handleClient').mockImplementation((req, pathname, viewer) => {
        const answer = handle(req, pathname, viewer)
        if (req.method === 'DELETE' && pathname === route) cancelling.resolve()
        return answer
      })
      if (posted) {
        const post = hub.api.postMessage.bind(hub.api)
        vi.spyOn(hub.api, 'postMessage').mockImplementationOnce(async (...args) => {
          const message = await post(...args)
          reached.resolve()
          await release.promise
          return message
        })
      } else {
        const devices = hub.store.listDevices.bind(hub.store)
        vi.spyOn(hub.store, 'listDevices').mockImplementationOnce(async () => {
          const rows = await devices()
          reached.resolve()
          await release.promise
          return rows
        })
      }
      run = hub.schedules.runDue(due)
      await reached.promise
      if (posted) expect(await receipt()).toBe((await delivered())[0]!.id)
      // A different viewer must learn nothing, including while the owner is posting.
      await expect(handle({ method: 'DELETE' } as IncomingMessage, route, { userId: '300' } as Viewer)).rejects.toMatchObject({ status: 404 })
      const response = page.waitForResponse(r => r.request().method() === 'DELETE' && new URL(r.url()).pathname === route)
      await cancel.click()
      await cancelling.promise
      if (!posted) {
        expect((await response).ok()).toBe(true)
        expect((await row()).status).toBe('cancelled')
      } else {
        // Keep the acknowledgement held through a separate authoritative read.
        await list()
      }
      release.resolve()
      await run
      const answer = await response
      await answer.finished()
      const messages = await delivered()
      expect(messages).toHaveLength(posted ? 1 : 0)
      if (posted) expect(await receipt()).toBe(messages[0]!.id)
      else expect(await receipt()).toBeFalsy()
      const done = posted && !repeat
      expect(await row()).toMatchObject({ status: done ? 'done' : 'cancelled', next_at: null,
        last_run_at: posted ? due : null, last_result: posted ? `posted ${messages[0]!.id}` : null })
      expect(answer.ok()).toBe(!done)
      if (done) await page.getByText(/already (been )?posted/i).first().waitFor()
      expect((await list()).some(s => s.id === schedule.id)).toBe(done)
      expect((await owner.delete(route, { headers: { origin } })).status()).toBe(404)
      await hub.schedules.runDue(due)
      await hub.schedules.runDue(due + 7 * day)
      expect(await delivered()).toEqual(messages)
      expect((await list()).find(s => s.id === neighbour.id)).toMatchObject({ status: 'pending', next_at: neighbour.next_at, last_run_at: null })
      await page.reload()
      // The dashboard can restore its open tab. Wait for navigation to mount
      // before asking the helper whether Agents already needs no click.
      await page.locator('.agents-button').waitFor()
      await openDashboardTab(page, 'Scheduled')
      await rows.first().waitFor()
      expect(await rows.count()).toBe(1)
      expect(await rows.locator('time').getAttribute('datetime')).toBe(new Date(neighbour.next_at!).toISOString())
    } finally {
      release.resolve()
      await run?.catch(() => {})
      await close()
    }
  }, 25_000)
}

for (const repeat of [false, true]) test.skipIf(!ready)(`cancellation after an interrupted schedule update consults the ${repeat ? 'recurring' : 'one-off'} receipt`, async () => {
  const { hub, owner, origin, due, route, row, delivered, receipt, close } = await fixture(repeat)
  try {
    // Same interruption as the retry control in schedules.test.ts. Here the
    // user cancels *before* another sweep can repair the pending schedule.
    const batch = hub.store.db.batch.bind(hub.store.db)
    const stop = vi.spyOn(hub.store.db, 'batch').mockImplementation((async (...args: Parameters<typeof batch>) => {
      const [statement] = args[0]
      if (typeof statement === 'object' && statement.sql.startsWith('UPDATE schedules SET status')) {
        stop.mockRestore()
        throw new Error('Lost schedule update')
      }
      return batch(...args)
    }) as typeof batch)
    await expect(hub.schedules.runDue(due)).rejects.toThrow('Lost schedule update')
    const message = await receipt()
    expect(message).toBeTruthy()
    expect(await row()).toMatchObject({ status: 'pending', next_at: due })
    const response = await owner.delete(route, { headers: { origin } })
    expect(response.ok()).toBe(repeat)
    expect(await row()).toMatchObject({ status: repeat ? 'cancelled' : 'done', next_at: null, last_result: `posted ${message}` })
    await hub.schedules.runDue(due + 7 * day)
    expect(await delivered()).toEqual([{ id: message }])
  } finally { await close() }
}, 25_000)

test.skipIf(!ready)('a repeat without cancellation advances once per occurrence', async () => {
  const { hub, due, row, delivered, close } = await fixture(true)
  try {
    await hub.schedules.runDue(due)
    await hub.schedules.runDue(due)
    expect(await delivered()).toHaveLength(1)
    expect(await row()).toMatchObject({ status: 'pending', next_at: due + 7 * day })
    await hub.schedules.runDue(due + 7 * day)
    expect(await delivered()).toHaveLength(2)
    expect(await row()).toMatchObject({ status: 'pending', next_at: due + 14 * day })
  } finally { await close() }
}, 25_000)

for (const repeat of [false, true]) test.skipIf(!ready)(`a slip on the cross costs nothing: Undo puts the ${repeat ? 'repeating' : 'scheduled'} message back once, as it was`, async () => {
  const { page, origin, channel, schedule, list, close } = await fixture(repeat)
  try {
    page.setDefaultTimeout(8000)
    await visit(page, `${origin}/#/c/${channel}`)
    await page.locator('.agents-button').waitFor()
    await openDashboardTab(page, 'Scheduled')
    const rows = page.locator('.scheduled-list .reminder-row.scheduled'), notice = page.locator('.snackbar', { hasText: 'Scheduled message cancelled' })
    await rows.nth(1).waitFor()
    await rows.first().hover()
    await rows.first().getByRole('button', { name: 'Cancel scheduled message' }).click()
    await notice.waitFor()
    await expect.poll(() => rows.count()).toBe(1)
    await notice.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => rows.count()).toBe(2)
    await notice.waitFor({ state: 'detached' })
    const back = (await list()).filter(s => s.status === 'pending' && s.next_at === schedule.next_at)
    expect(back.map(({ content, cron, channel_id }) => ({ content, cron, channel_id }))).toEqual([{ content: schedule.content, cron: schedule.cron, channel_id: schedule.channel_id }])
  } finally { await close() }
}, 40_000)

test.skipIf(!ready)('Undo on a message whose time has come sends nothing, and keeps its words in the list', async () => {
  const { page, origin, channel, due, list, close } = await fixture(false)
  try {
    page.setDefaultTimeout(8000)
    await visit(page, `${origin}/#/c/${channel}`)
    await page.locator('.agents-button').waitFor()
    await openDashboardTab(page, 'Scheduled')
    const rows = page.locator('.scheduled-list .reminder-row.scheduled')
    await rows.nth(1).waitFor()
    await rows.first().hover()
    await rows.first().getByRole('button', { name: 'Cancel scheduled message' }).click()
    const undo = page.locator('.snackbar').getByRole('button', { name: 'Undo' })
    await undo.waitFor()
    await page.evaluate(at => { Date.now = () => at }, due + 1000)
    await undo.click()
    await page.locator('.snackbar', { hasText: 'Not scheduled again: its time has passed.' }).waitFor()
    await rows.filter({ hasText: 'No longer scheduled' }).getByRole('textbox').waitFor()
    expect((await list()).filter(s => s.status === 'pending')).toHaveLength(1)
  } finally { await close() }
}, 40_000)

test.skipIf(!ready)('a reminder cancelled by a slip comes back with Undo, for the same time and note', async () => {
  const { page, owner, origin, channel, close } = await fixture(false)
  try {
    page.setDefaultTimeout(8000)
    const at = Date.now() + 3 * day
    expect((await owner.post('/client/schedules', { headers: { origin }, data: { kind: 'reminder', channel_id: channel, content: 'Ask about the lease', at } })).ok()).toBe(true)
    await visit(page, `${origin}/#/c/${channel}`)
    await page.locator('.agents-button').waitFor()
    await openDashboardTab(page, 'Scheduled')
    const row = page.locator('.scheduled-list .reminder-row', { hasText: 'Ask about the lease' })
    await row.hover()
    await row.getByRole('button', { name: 'Cancel reminder' }).click()
    await row.waitFor({ state: 'detached' })
    await page.locator('.snackbar', { hasText: 'Reminder cancelled' }).getByRole('button', { name: 'Undo' }).click()
    await row.waitFor()
    const kept = (await (await owner.get('/client/reminders')).json()).reminders as Array<{ at: number; note: string }>
    expect(kept.map(({ at, note }) => ({ at, note }))).toEqual([{ at, note: 'Ask about the lease' }])
  } finally { await close() }
}, 40_000)
