import { snowflake } from '../src/config.ts'
// Disclosure belongs to what was shown when the row opened. A fresh request,
// schedule or queue report can reuse the same channel, slot or even item id.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'
import { pairedEvents } from './paired-events.ts'
import { holdRow } from './hold-in-view.ts'

let f: Fold, thread: string, seq = 0
const day = 86_400_000
const send = async (path: string, method: string, body: unknown) => {
  const r = await fetch(`${f.hub.localUrl}/hub/${path}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect(r.status).toBe(200)
}
const report = (items: unknown[]) => send(`queues/${thread}`, 'PUT', { seq: ++seq, items, left: [], sleep: null, merge_auto: true })

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Photo import' })
  await t.send('Check the drawings.')
  thread = t.id
  await send('hello', 'POST', { features: ['delivery'] })
  await waitFor(() => f.hub.sessions.summaryOf(thread)?.sendChoice === true)
  await f.demo.website.send(`<@${f.owner}> Review the drawings.`)
  await f.hub.search.flush()
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

async function phone(theme: string) {
  const p = await f.page({ width: 320, height: 568 }, { theme, chatFont: '24' }, { touch: true, ios: true })
  if (engine === 'webkit') await pairedEvents(f, p)
  return p
}
// Chat size doesn't enlarge control labels. Stress those separately, without
// overriding wrapping, dimensions, clipping or hit regions.
async function enlarge(p: Page) {
  await p.addStyleTag({ content: `:is(.agents-panel,.inbox-panel,.wait-panel) :is(.ov-title,.ov-line,.ov-age,.ov-open,.ov-choices button,.ov-rail-dismiss,.run-tools button,.inbox-title,.cm-author,.title-age,.reminder-text,.reminder-when,.reminder-where,.reminder-actions button,.queue-who,.queue-label,.queue-text,.queue-ago,.queue-why) {font-size:24px !important;line-height:1.2 !important}` })
  await p.evaluate(() => document.fonts.ready.then(() => {}))
}
// On touch a row's actions are in the menu a hold on it opens; its hidden Actions button opens the
// same menu for a keyboard or VoiceOver, and says whether it is open.
const trigger = (row: Locator) => row.getByRole('button', { name: /^Actions for / })
const expanded = (row: Locator) => trigger(row).getAttribute('aria-expanded')
const face = (row: Locator) => row.locator('.hold-row[data-hold]').first()
const menu = (p: Page) => p.locator('.sheet[role=menu]')
const item = (p: Page, name: string) => menu(p).getByRole('menuitem', { name, exact: true })
async function hit(button: Locator, centre = true) {
  // The box can be 44px but clipped by the list or covered by a neighbour.
  if (centre) await button.evaluate(b => b.scrollIntoView({ block: 'center' }))
  return button.evaluate(b => {
    const r = b.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2
    return [0, -21, 21].every(d => b.contains(document.elementFromPoint(x + d, y)) && b.contains(document.elementFromPoint(x, y + d)))
  })
}
async function fits(row: Locator, selector: string) {
  return row.evaluate((el, s) => {
    const box = el.getBoundingClientRect()
    const labels = [...el.querySelectorAll<HTMLElement>(s)]
    return labels.length > 0 && labels.every(e => {
      const b = e.getBoundingClientRect()
      return e.innerText && getComputedStyle(e).visibility === 'visible' && b.width > 0 && b.left >= box.left - 1 && b.right <= box.right + 1 && e.scrollWidth <= e.clientWidth + 1
    })
  }, selector)
}

async function gestures(p: Page, row: Locator) {
  // A hold opens the menu, its last action whole to a finger, and Escape puts it away. (A drag
  // across a row is the page's now, a Back or a drawer's close: hold-rows checks it moves nothing.)
  await face(row).evaluate(el => el.scrollIntoView({ block: 'center' }))
  await holdRow(face(row))
  await menu(p).waitFor()
  expect(await expanded(row)).toBe('true')
  expect.soft(await hit(menu(p).getByRole('menuitem').last(), false)).toBe(true)
  await p.keyboard.press('Escape')
  await expect.poll(() => menu(p).count()).toBe(0)
  expect(await expanded(row)).toBe('false')
}

// The row draws the action once, as its quick button, whole to a finger at this size too (each action
// asked for here is a quick one: Dismiss, Cancel Message, Cancel Reminder, a queued message's
// Delete). From its Actions button Enter opens the menu, and the arrow keys reach the action.
async function focusAction(p: Page, row: Locator, name: string, steps = 1) {
  expect(await row.getByRole('button', { name, exact: true }).count()).toBe(1)
  expect.soft(await hit(row.getByRole('button', { name, exact: true }))).toBe(true)
  const action = item(p, name)
  await trigger(row).focus()
  await p.keyboard.press('Enter')
  await menu(p).waitFor()
  // The sheet may start on its first item or before it: the action is `steps` down at most.
  for (let i = 0; i < steps && !await action.evaluate(el => document.activeElement === el); i++) await p.keyboard.press('ArrowDown')
  expect(await action.evaluate(el => document.activeElement === el)).toBe(true)
  expect(await hit(action)).toBe(true)
  return action
}

async function listFocus(p: Page, list: Locator) {
  const url = p.url()
  const ring = () => list.evaluate(el => {
    const b = el.getBoundingClientRect(), s = getComputedStyle(el)
    return document.activeElement === el && b.top < innerHeight && b.bottom > 0 && b.width > 0 && s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0
  })
  // The list has the focus from the moment the row goes. Its ring is there once he moves with a key (last-input.ts).
  expect(await list.evaluate(el => document.activeElement === el)).toBe(true)
  // Region shortcuts must not leak to the channel list underneath the phone panel.
  for (const key of ['F6', 'Shift+F6', 'Enter']) {
    await p.keyboard.press(key)
    expect(await ring()).toBe(true)
  }
  await p.keyboard.press('Tab')
  expect(await list.evaluate(el => el !== document.activeElement && el.contains(document.activeElement))).toBe(true)
  expect(p.url()).toBe(url)
}

for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!behaviour)(`Agents: a press on a retired Dismiss cannot approve the next request, ${theme}`, async () => {
    const p = await phone(theme), id = f.demo.website.id
    const ask = { messageId: '100', text: 'Check photo A?', choices: [{ label: 'Approve', customId: 'a', style: 1 }] }
    const request = { id, state: 'waiting', title: 'Archive', since: new Date(Date.now() - 500_000).toISOString(), ask }
    const calls: string[] = []
    try {
      await p.route('**/client/overview', r => r.fulfill({ json: { sessions: [request], machines: [] } }))
      await p.route('**/client/interactions', r => {
        calls.push(r.request().postDataJSON().messageId)
        return r.fulfill({ json: { acknowledged: false } })
      })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await enlarge(p)
      await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.agents-button').tap()
      const panel = p.locator('.agents-panel'), row = panel.locator('.ov-item')
      await focusAction(p, row, 'Dismiss')
      await p.keyboard.press('Alt+ArrowLeft')
      await expect.poll(() => menu(p).count()).toBe(0)
      expect(await expanded(row)).toBe('false')
      expect(await trigger(row).evaluate(el => el === document.activeElement)).toBe(true)
      const dismiss = await focusAction(p, row, 'Dismiss')
      const b = (await dismiss.boundingBox())!, point = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
      const c = engine === 'chromium' ? await p.context().newCDPSession(p) : null
      if (c) await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
      else { await p.mouse.move(point.x, point.y); await p.mouse.down() }
      f.hub.events.send('SESSION_STATE', { ...request, ask: { ...ask, messageId: '101', text: 'Photo 2' } }, { channelId: id })
      await row.getByText('Photo 2').waitFor()
      // The menu went with the request it was opened on; the finger's lift presses nothing.
      await expect.poll(() => menu(p).count()).toBe(0)
      const approve = row.getByRole('button', { name: 'Approve' })
      if (c) {
        await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await c.detach()
      } else await p.mouse.up()
      await listFocus(p, panel.locator('.panel-body'))
      expect(calls).toEqual([])
      expect(await row.getByText('Photo 2').count()).toBe(1)
      await approve.tap()
      await row.getByText(/bot didn't answer/).waitFor()
      expect(calls).toEqual(['101'])
    } finally { await p.context().close() }
  }, 45_000)

  test.skipIf(!behaviour)(`Agents: enlarged answers and disclosure stay separate, ${theme}`, async () => {
    const p = await phone(theme)
    const now = Date.now(), since = new Date(now - 12 * day).toISOString()
    const ask = { text: 'Use this cover?', messageId: '601', choices: [{ customId: 'publish', label: 'Publish the approved preview', style: 1 }, { customId: 'hold', label: 'Hold', style: 2 }] }
    const waiting = { id: f.demo.thread.id, title: 'Review the cover', state: 'waiting', since, ask }
    const open = { ...waiting, id: f.demo.website.id, title: 'Choose artwork', ask: { messageId: '602', text: 'Which photo?' } }
    const running = { id: f.demo.kimaki.id, title: 'Review the archive', state: 'busy', since, runStartedAt: now - 12 * day }
    const scheduled = { id: '501', kind: 'message', channel_id: open.id, status: 'pending', content: 'Send the preview', next_at: now + day, created_at: now }
    const calls: string[] = []
    try {
      await p.route('**/client/overview', r => r.fulfill({ json: { sessions: [waiting, open, running], machines: [], server_time_ms: now } }))
      await p.route('**/client/schedules', r => r.fulfill({ json: { schedules: [scheduled] } }))
      await p.route(/\/client\/(interactions|schedules\/501)$/, r => { calls.push(r.request().method()); return r.fulfill({ json: {} }) })
      await f.go(p, `#/c/${running.id}`)
      await enlarge(p)
      await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.agents-button').tap()
      const panel = p.locator('.agents-panel')
      const row = panel.locator('.ov-item', { hasText: waiting.title }), other = panel.locator('.ov-item', { hasText: open.title })
      await row.waitFor()
      expect.soft(await fits(row, '.ov-title,.ov-age,.ov-choices button')).toBe(true)
      expect.soft(await hit(face(other))).toBe(true)
      expect.soft(await hit(other.locator('.ov-open'))).toBe(true)
      await gestures(p, row)
      await focusAction(p, row, 'Dismiss')
      expect.soft(await fits(row, '.ov-title,.ov-age,.ov-choices button')).toBe(true)
      await p.keyboard.press('Escape')
      await expect.poll(() => menu(p).count()).toBe(0)
      expect(await trigger(row).evaluate(e => document.activeElement === e)).toBe(true)
      expect.soft(await hit(row.getByRole('button', { name: 'Hold' }))).toBe(true)
      await holdRow(face(row))
      await menu(p).waitFor()
      f.hub.events.send('SESSION_STATE', { ...waiting, ask: { ...ask, text: 'Another question', messageId: '603' } }, { channelId: waiting.id })
      await row.getByText('Another question').waitFor()
      expect(await expanded(row)).toBe('false')
      await panel.getByRole('tab', { name: 'Running' }).tap()
      const run = panel.locator('.run-touch')
      await run.waitFor()
      // Its name has one line and ends in dots; its time is whole.
      expect(await fits(run, '.ov-age')).toBe(true)
      // Stop stays on the row; a hold offers Select, the model and Dismiss.
      await holdRow(face(run))
      expect((await menu(p).getByRole('menuitem').allInnerTexts()).map(t => t.trim())).toEqual(['Select', 'Change Model', 'Dismiss'])
      expect.soft(await fits(run, '.ov-age')).toBe(true)
      await p.keyboard.press('Escape')
      await expect.poll(() => menu(p).count()).toBe(0)
      expect(await hit(run.getByRole('button', { name: 'Stop', exact: true }))).toBe(true)
      await panel.getByRole('tab', { name: 'Scheduled' }).tap()
      const schedule = panel.locator('.reminder-row.scheduled')
      await focusAction(p, schedule, 'Cancel Message', 2)
      f.hub.events.send('SCHEDULE_UPDATE', { ...scheduled, content: 'Send a fresh preview' })
      await schedule.getByText('Send a fresh preview').waitFor()
      expect.soft(await expanded(schedule)).toBe('false')
      await p.keyboard.press('Enter')
      await listFocus(p, panel.locator('.scheduled-list'))
      expect(calls).toEqual([])
    } finally { await p.context().close() }
  }, 45_000)

  test.skipIf(!behaviour)(`Notifications: a new time or mention retires the exposed action, ${theme}`, async () => {
    const p = await phone(theme)
    const now = Date.now(), reminder = { id: '876', kind: 'reminder', channel_id: f.demo.website.id, content: 'Check the preview', status: 'pending', next_at: now + day, created_at: now }
    const due = { ...reminder, id: '875', status: 'done', content: 'Choose a photo', next_at: null, created_at: now - day }
    const replacement = snowflake()
    let changed = false, deletes = 0
    try {
      await p.route('**/client/schedules', r => r.fulfill({ json: { schedules: [reminder, due] } }))
      await p.route('**/client/schedules/876', r => { deletes++; return r.fulfill({ json: {} }) })
      await p.route('**/client/inbox', async r => {
        const response = await r.fetch(), { mentions: [m] } = await response.json()
        const message = changed ? { ...m.message, id: replacement, content: 'Another drawing' } : m.message
        return r.fulfill({ json: { mentions: [{ ...m, message }] } })
      })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await enlarge(p)
      await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.user-panel > .inbox-button').tap()
      const panel = p.locator('.inbox-panel')
      // A phone's Inbox is Discord's Notifications page: no tabs, only due reminders on it; the
      // rest are on the Reminders page its head opens, and a mention's row has no actions but its hold's sheet.
      await panel.locator('.panel-head').getByRole('button', { name: 'Reminders' }).tap()
      const row = panel.locator('.reminder-row:not(.due)')
      await row.waitFor()
      for (const name of ['Later', 'Done']) expect(await hit(panel.locator('.reminder-row.due').getByRole('button', { name, exact: true }))).toBe(true)
      // The time is whole; the place and the words under it give way, as in Scheduled.
      expect.soft(await fits(row, 'time')).toBe(true)
      await gestures(p, row)
      expect(deletes).toBe(0)
      await focusAction(p, row, 'Cancel Reminder')
      expect.soft(await fits(row, 'time')).toBe(true)
      f.hub.events.send('SCHEDULE_UPDATE', { ...reminder, next_at: now + 2 * day })
      await row.locator(`time[datetime="${new Date(now + 2 * day).toISOString()}"]`).waitFor()
      expect.soft(await expanded(row)).toBe('false')
      await p.keyboard.press('Enter')
      await listFocus(p, panel.locator('.panel-body'))
      await panel.locator('.panel-back').first().tap()
      expect.soft(deletes).toBe(0)
      const card = panel.locator('.notif', { hasText: 'mentioned you in' })
      const face = card.locator('.notif-open')
      expect.soft(await fits(card, '.notif-line,.notif-ago')).toBe(true)
      // By keys, as the cards' action was: the row's own menu key opens its sheet, focus in it.
      await face.focus()
      await p.keyboard.press('Shift+F10')
      // WebKit's key sends no menu event of its own: it is sent for it.
      if (engine !== 'chromium') await face.dispatchEvent('contextmenu')
      const sheet = p.locator('.sheet-layer .sheet-item', { hasText: /^Mark (As Read|Unread)$/ })
      await sheet.waitFor()
      expect(await sheet.evaluate(el => el.closest('.sheet-layer')!.contains(document.activeElement))).toBe(true)
      changed = true
      f.hub.events.send('MENTIONS_RESTORED', { message_ids: [replacement] })
      await card.getByText('Another drawing').waitFor()
      await sheet.waitFor({ state: 'detached' })
      await listFocus(p, panel.locator('.panel-body'))
      expect(await fits(card, '.notif-line,.notif-ago')).toBe(true)
      // A hold's Cancel Reminder runs, once, on the reminder it was held on.
      await panel.locator('.panel-head').getByRole('button', { name: 'Reminders' }).tap()
      await row.waitFor()
      await holdRow(row.locator('xpath=descendant-or-self::*[@data-hold]').first())
      await item(p, 'Cancel Reminder').tap()
      // A cancelled reminder is gone for good, so it asks first; the answer cancels it, once.
      await p.locator('.sheet.confirm').getByRole('button', { name: 'Cancel Reminder', exact: true }).tap()
      await expect.poll(() => deletes).toBe(1)
    } finally { await p.context().close() }
  }, 45_000)

  test.skipIf(!behaviour)(`Queue: reversal, replacement, reorder and an explicit retry, ${theme}`, async () => {
    const now = Date.now()
    const first = { id: 'p1', from: { kind: 'agent', name: 'Archive Review Assistant' }, text: 'Compare the colour samples', queuedAt: now - 89 * day }
    const second = { ...first, id: 'p2', queuedAt: now - 400_000, text: 'Review this drawing', undelivered: 'Offline' }
    await report([first, second])
    const p = await phone(theme), calls: unknown[] = []
    try {
      await p.route('**/queue/actions', r => { calls.push(r.request().postDataJSON()); return r.fulfill({ json: { result: 'started' } }) })
      await f.go(p, `#/c/${thread}`)
      await enlarge(p)
      await p.locator('.send-strip .strip-count').tap()
      const rows = p.locator('.wait-panel[data-open] .queue-row'), bad = rows.nth(1)
      await bad.waitFor()
      expect(await fits(rows.first(), '.queue-ago,.queue-label')).toBe(true)
      expect.soft(await hit(face(bad))).toBe(true)
      await gestures(p, bad)
      expect(calls).toEqual([])
      await focusAction(p, bad, 'Delete', 2)
      expect.soft(await fits(bad, '.queue-ago,.queue-label')).toBe(true)
      const replacement = { ...second, text: 'New drawing', queuedAt: now }
      await report([first, replacement])
      await bad.getByText('New drawing').waitFor()
      expect.soft(await expanded(bad)).toBe('false')
      await p.keyboard.press('Enter')
      const list = p.locator('.wait-panel[data-open] .queue-rows')
      await listFocus(p, list)
      await holdRow(face(bad))
      expect(calls).toEqual([])
      expect(await expanded(bad)).toBe('true')
      await item(p, 'Retry').focus()
      await report([replacement, first])
      await rows.first().getByText('New drawing').waitFor()
      expect(await expanded(rows.first())).toBe('false')
      await listFocus(p, list)
      const url = p.url()
      await p.keyboard.press('Alt+ArrowLeft')
      await list.waitFor({ state: 'detached' })
      expect(p.url()).toBe(url)
      expect(calls).toEqual([])
      await p.locator('.send-strip .strip-count').tap()
      await holdRow(face(rows.first()))
      const retry = item(p, 'Retry')
      expect(await hit(retry)).toBe(true)
      await retry.tap()
      await rows.first().getByText(/Already started/).waitFor()
      expect(calls).toEqual([{ item: 'p2', action: 'retry' }])
    } finally { await p.context().close() }
  }, 45_000)
}
