// The Scheduled drawer for every server, as it is laid out today: a section per kind (messages,
// reminders, then each machine's routines), one row of two lines each: what is
// written, and when and where under it. Seeded with one of each state: a one-off, a repeat, a reminder, a message
// that could not be sent, routines on two machines, one of them paused.
// FOLD_SHOTS=before|after takes the stills for the pair (fold-kit.ts).

import { openDashboardTab } from './dashboard-tab.ts'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { TextChannel } from 'discord.js'
import { behaviour, ready, startFold, still, stills, type Fold, type Size } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

let f: Fold
let board = ''
let watch = ''
const HOUR = 3_600_000
const at = (ms: number) => new Date(Date.now() + ms).toISOString()
let routines: unknown

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const kimaki = f.demo.kimaki as TextChannel
  board = (await kimaki.threads.create({ name: 'Tide board (auto-updated)' })).id
  watch = (await kimaki.threads.create({ name: 'Build box watcher' })).id
  const r = (id: string, prompt: string, schedule: string, thread: string, next: number, extra: object = {}) => ({ id, prompt, schedule, channel_id: kimaki.id, thread_id: thread, agent: 'build', model: 'model-large', next_run: at(next), status: 'planned', ...extra })
  routines = {
    machines: [
      { machine: 'buildbox', updated_at: Date.now(), routines: [r('r5', 'Nightly backup check: read tasks/backup.md and report failures only.', '0 2 * * * (UTC)', watch, 9 * HOUR)] },
      { machine: 'workstation', updated_at: Date.now(), routines: [
        r('r1', 'Daily price check: read tasks/price-check.md and follow it. Post only what changed.', '30 6 * * * (UTC)', board, 5 * HOUR),
        r('r2', 'Weekly summary of the price board for the owner.\nKeep it short.', '0 9 * * 1 (UTC)', board, 50 * HOUR),
        r('r3', 'Check the build box heartbeat and say only if it stopped.', '*/30 * * * * (UTC)', watch, 0.4 * HOUR),
        r('r4', 'One-off: rerun the slow test suite once the box is back.', `at ${at(26 * HOUR)}`, watch, 26 * HOUR, { status: 'paused' }),
      ] },
    ],
  }
  const p = await open()
  await f.go(p, NO_CHAT)
  await p.evaluate(async ([thread, soon]) => {
    const post = async (body: object) => {
      const r = await fetch('/client/schedules', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      if (!r.ok) throw new Error(await r.text())
    }
    await post({ kind: 'message', channel_id: thread, content: 'Remember to rotate the test keys today', at: soon })
    await post({ kind: 'message', channel_id: thread, content: 'Weekly: post the board summary', cron: '0 9 * * 1', zone: 'UTC' })
    await post({ kind: 'reminder', channel_id: thread, content: 'Check the price board numbers', at: soon + 3_600_000 })
  }, [board, Date.now() + 3 * HOUR] as const)
  await p.context().close()
  // One that could not be sent: what the hub keeps after a failed post.
  const one = await f.hub.schedules.handleClient({ method: 'GET' } as never, '/client/schedules', { userId: f.owner } as never) as { schedules: Array<{ id: string; content: string }> }
  const failed = one.schedules.find((s) => s.content.startsWith('Remember'))!
  await f.hub.store.db.execute({ sql: "INSERT INTO schedules (id, user_id, kind, channel_id, message_id, content, zone, flags, delivery, cron, next_at, status, last_run_at, last_result, created_at) SELECT 'failed1', user_id, kind, channel_id, NULL, 'Post the release notes', zone, flags, delivery, NULL, NULL, 'failed', ?, 'Missing permission to send here', created_at FROM schedules WHERE id = ?", args: [Date.now() - HOUR, failed.id] })
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

async function open(size: Size = 'desktop') {
  const p = await f.page(size)
  await p.route('**/client/routines', (r) => r.fulfill({ json: routines }))
  await p.route('**/client/services', (r) => r.fulfill({ json: { available: false, services: [] } }))
  return p
}
async function drawer(p: Page, phone = false) {
  await f.go(p, `#/c/${watch}`)
  if (phone) await p.locator('.chat-header .icon-button.menu').click()
  await openDashboardTab(p, 'Scheduled')
  await p.locator('.scheduled-list .reminder-row').first().waitFor()
  await p.waitForTimeout(500)
}
const rows = (p: Page) => p.locator('.scheduled-list .reminder-row')

test.skipIf(!behaviour)('the drawer keeps its layout: sections, one row of two lines each: what is written, and when and where', async () => {
  const p = await open()
  await drawer(p)
  expect(await p.locator('.scheduled-list .db-list-head').allTextContents()).toEqual(['Messages 3', 'Reminders 1', 'Routines on Buildbox 1', 'Routines on Workstation 4'])
  expect(await rows(p).count()).toBe(9)
  // Every row starts both its lines on the same left edge, and all are as high as one another.
  const lefts = await p.locator('.scheduled-list .reminder-text').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left)))
  expect(new Set(lefts).size).toBe(1)
  const whens = await p.locator('.scheduled-list .reminder-when').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left)))
  expect(new Set(whens).size).toBe(1)
  expect(new Set([...lefts, ...whens]).size).toBe(1)
  // (Why one was not sent is read to its end.)
  expect(new Set(await rows(p).evaluateAll((els) => els.filter((e) => !e.querySelector('.reminder-error')).map((e) => Math.round(e.getBoundingClientRect().height))))).toEqual(new Set([52]))
  // How often in words, the schedule as written on hover; Kimaki's usual "planned" is not said.
  const meta = (text: string) => rows(p).filter({ hasText: text }).locator('.routine-meta')
  expect(await meta('Weekly summary').textContent()).toMatch(/^(Mon|Sun|Tues)days at \d\d:\d\d$/)
  expect(await meta('Weekly summary').getAttribute('title')).toBe('0 9 * * 1 (UTC)')
  expect(await meta('heartbeat').textContent()).toBe('Every 30 minutes')
  expect(await meta('rerun the slow').textContent()).toMatch(/^Once, \d+ \w+ \d\d:\d\d$/)
  // Paused: a quiet pill with the pause mark, and the row in the muted colour.
  const paused = rows(p).filter({ hasText: 'rerun the slow' })
  expect(await paused.getAttribute('class')).toContain('paused')
  expect(await paused.locator('.routine-state svg').count()).toBe(1)
  // What is written stands first, and what does not fit its line is there on a hover.
  for (const r of await rows(p).all()) {
    const [w, t] = await Promise.all([r.locator('.reminder-when').boundingBox(), r.locator('.reminder-text').boundingBox()])
    expect(t!.y).toBeLessThan(w!.y)
    expect(await r.locator('.reminder-text').getAttribute('title')).toBeTruthy()
  }
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a routine has the whole width where no row has a cross, and on a phone, where words go on under a button', async () => {
  for (const size of ['desktop', 'phone'] as const) {
    const p = await open(size)
    if (size === 'desktop') await p.route('**/client/schedules', (r) => r.fulfill({ json: { schedules: [] } }))
    await drawer(p, size === 'phone')
    const routine = p.locator('.scheduled-list .reminder-row.routine')
    await expect.poll(() => routine.count()).toBe(5)
    expect(await rows(p).count()).toBe(size === 'desktop' ? 5 : 9)
    expect(new Set(await routine.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().right - el.querySelector('.reminder-main')!.getBoundingClientRect().right)))), size).toEqual(new Set([8]))
    await p.context().close()
  }
}, 60_000)

for (const [name, size] of [['1440', 'desktop'], ['phone', 'phone']] as const) {
  test.skipIf(!stills)(`stills: scheduled drawer at ${name}`, async () => {
    const p = await open(size)
    await drawer(p, size === 'phone')
    await still(p, `scheduled-${name}`)
    if (size === 'phone') {
      await p.locator('.side-panel .panel-body').evaluate((e) => e.scrollTo(0, e.scrollHeight))
      await p.waitForTimeout(300)
      await still(p, `scheduled-${name}-end`)
    } else {
      const row = rows(p).filter({ hasText: 'Weekly: post the board summary' })
      const box = (await row.boundingBox())!
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      await p.mouse.move(at.x, at.y)
      await still(p, `scheduled-${name}-hover`, undefined, { pointer: at })
    }
    await p.context().close()
  }, 90_000)
}
