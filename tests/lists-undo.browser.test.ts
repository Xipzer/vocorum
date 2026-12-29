// A thing he put away from a list of his (a bookmark, a pin, a reminder that came, a message that was not sent, words half
// changed) comes back by one press as it stood, on every device, and nothing is written or sent anew for it.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { atRest, behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const ask = (p: Page, method: string, path: string, body?: object) => p.evaluate(async ([m, to, json]) => {
  const r = await fetch(to, { method: m, ...(json ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) } : {}) })
  return r.status === 204 ? null : r.json()
}, [method, path, body] as const)
const undo = async (p: Page, touch: boolean, name = '') => {
  const it = p.getByRole('button', { name: 'Undo', exact: true })
  await it.waitFor()
  if (name && process.env['SHOTS_TO']) { await atRest(p); await p.screenshot({ path: `${process.env['SHOTS_TO']}/${name}-${touch ? 'phone' : 'computer'}-${engine}.png` }) }
  await (touch ? it.tap() : it.click())
}
const open = async (touch: boolean, at: string) => {
  const p = await f.page(touch ? 'phone' : 'desktop', {}, { touch, ios: touch })
  await f.go(p, at)
  return p
}
// By the button beside it on a computer, by the row's menu on a phone.
const act = async (p: Page, row: Locator, touch: boolean, button: string, item = button) => {
  if (!touch) { await row.hover(); return row.getByRole('button', { name: button }).click() }
  await row.locator('.hold-row-a11y').first().evaluate((el: HTMLElement) => el.click())
  await p.locator('.sheet-item', { hasText: item }).first().tap()
}
const inbox = async (p: Page, touch: boolean, tab: string) => {
  if (touch) await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.inbox-button').first().click()
  if (touch) await p.locator('.inbox-panel').getByRole('button', { name: tab }).tap()
  else await p.getByRole('tab', { name: tab }).click()
}
const scheduled = async (p: Page, touch: boolean) => {
  if (touch) await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.agents-button').first().click()
  await p.getByRole('tab', { name: 'Scheduled' }).click()
}

for (const touch of [false, true]) {
  const on = touch ? 'a phone' : 'a computer'
  test.skipIf(!behaviour)(`${on}: a bookmark removed from the list comes back to its place in it`, async () => {
    const p = await open(touch, `#/c/${f.demo.website.id}`)
    try {
      const words = ['one', 'two', 'three'].map((w) => `${w} of ${on}`)
      for (const w of words) { const m = await f.demo.website.send(w); await ask(p, 'PUT', `/client/bookmarks/${f.demo.website.id}/${m.id}`); await p.waitForTimeout(20) }
      await f.hub.events.flush()
      await inbox(p, touch, 'Bookmarks')
      const rows = p.locator('.reminder-row', { hasText: on }), order = () => rows.locator('.reminder-text').allInnerTexts().then((all) => all.map((t) => t.match(/(one|two|three) of/)?.[1]))
      await expect.poll(order).toEqual(['three', 'two', 'one'])
      await act(p, rows.nth(1), touch, 'Remove bookmark', 'Remove Bookmark')
      await expect.poll(order).toEqual(['three', 'one'])
      await undo(p, touch, 'bookmark')
      await expect.poll(order).toEqual(['three', 'two', 'one'])
      const kept = (await ask(p, 'GET', '/client/bookmarks')).bookmarks.map((b: { message: { content: string } }) => b.message.content)
      expect(kept.filter((c: string) => c.endsWith(on))).toEqual([...words].reverse())
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${on}: an unpinned message is pinned again, and the chat says nothing of it`, async () => {
    const m = await f.demo.website.send(`the plan of ${on}`)
    await m.pin()
    await f.hub.events.flush()
    const p = await open(touch, `#/c/${f.demo.website.id}`)
    try {
      const lines = () => f.hub.twin.prisma.message.count({ where: { channelId: f.demo.website.id, type: 6 } }), before = await lines()
      if (touch) { await p.locator('.chat-header .chat-title').tap(); await p.locator('.channel-panel').getByRole('tab', { name: 'Pins' }).tap() }
      else await p.getByRole('button', { name: 'Pinned Messages', exact: true }).click()
      const pin = p.locator('.pin', { hasText: `the plan of ${on}` })
      await pin.waitFor()
      await act(p, pin, touch, 'Unpin')
      await pin.waitFor({ state: 'detached' })
      await undo(p, touch, 'pin')
      await pin.waitFor()
      expect((await f.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: m.id } })).pinned).toBe(true)
      expect(await lines()).toBe(before)
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${on}: a reminder that came and was done stands there again, due as before`, async () => {
    const p = await open(touch, `#/c/${f.demo.website.id}`)
    try {
      const at = Date.now() + 3_600_000, s = await ask(p, 'POST', '/client/schedules', { kind: 'reminder', channel_id: f.demo.website.id, at, content: `feed the fish on ${on}` })
      await f.hub.schedules.runDue(at)
      await inbox(p, touch, 'Reminders')
      const row = p.locator('.reminder-row.due', { hasText: `feed the fish on ${on}` }), done = row.getByRole('button', { name: 'Done' })
      await (touch ? done.tap() : done.click())
      await row.waitFor({ state: 'detached' })
      await undo(p, touch, 'reminder')
      await row.waitFor()
      const kept = (await ask(p, 'GET', '/client/schedules')).schedules.find((x: { id: string }) => x.id === s.id)
      expect(kept).toMatchObject({ status: 'done', last_run_at: expect.any(Number) })
      await ask(p, 'DELETE', `/client/schedules/${s.id}`)
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${on}: a message that was not sent, put away, is there again as not sent; words half changed come back too`, async () => {
    const p = await open(touch, NO_CHAT)
    try {
      const words = `pay the baker on ${on}`, at = Date.now() + 3_600_000
      const s = await ask(p, 'POST', '/client/schedules', { kind: 'message', channel_id: f.demo.website.id, at, content: words })
      const api = f.hub.api, post = api.postMessage
      api.postMessage = async () => { throw new Error('You cannot send messages here') }
      try { await f.hub.schedules.runDue(at) } finally { api.postMessage = post }
      await scheduled(p, touch)
      const row = p.locator('.reminder-row.scheduled', { hasText: words })
      await row.getByText('Not sent').waitFor()
      await act(p, row, touch, 'Dismiss')
      await row.waitFor({ state: 'detached' })
      await undo(p, touch, 'not-sent')
      await row.getByText('Not sent').waitFor()
      expect((await ask(p, 'GET', '/client/schedules')).schedules.find((x: { id: string }) => x.id === s.id)).toMatchObject({ status: 'failed', content: words })
      expect(await f.hub.twin.prisma.message.count({ where: { channelId: f.demo.website.id, content: words } })).toBe(0)
      await act(p, row, touch, 'Edit scheduled message', 'Edit Message')
      const box = p.locator('.scheduled-list .edit-box textarea')
      await box.fill('pay the baker twice, and the milkman')
      await box.press('Escape')
      await box.waitFor({ state: 'detached' })
      await undo(p, touch, 'words')
      expect(await box.inputValue()).toBe('pay the baker twice, and the milkman')
      await box.fill(words)
      await box.press('Escape')
      await box.waitFor({ state: 'detached' })
      expect(await p.getByRole('button', { name: 'Undo', exact: true }).count()).toBe(0)
      await ask(p, 'DELETE', `/client/schedules/${s.id}`)
    } finally { await p.context().close() }
  }, 60_000)
}

test.skipIf(!behaviour)('a computer: a mention dismissed from its card comes back by Undo, in For you and in Mentions', async () => {
  const p = await open(false, `#/c/${f.demo.website.id}`)
  try {
    await f.demo.kimaki.send(`<@${f.owner}> sweep the porch`)
    await f.hub.events.flush()
    await p.locator('.inbox-button').first().click()
    for (const tab of ['For you', 'Mentions']) {
      await p.getByRole('tab', { name: tab }).click()
      const words = p.locator('.inbox-panel').getByText('sweep the porch')
      await words.waitFor()
      await words.hover()
      await p.locator('.inbox-panel').getByRole('button', { name: 'Dismiss', exact: true }).first().click()
      await words.waitFor({ state: 'detached' })
      await p.getByText('Dismissed 1 mention').waitFor()
      await undo(p, false, tab === 'Mentions' ? 'mention' : '')
      await words.waitFor()
      await p.reload()
      await p.locator('.inbox-button').first().click()
    }
    await p.locator('.inbox-panel').getByText('sweep the porch').waitFor()
  } finally { await p.context().close() }
}, 60_000)
