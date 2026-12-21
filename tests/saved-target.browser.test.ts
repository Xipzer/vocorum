import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { holdRow } from './hold-in-view.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() })
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!ready)('an open Later menu retires when another window moves the same reminder', async () => {
  const p = await f.page('desktop')
  const original = { id: '877', kind: 'reminder', channel_id: f.demo.website.id, content: 'Check draft', status: 'done', created_at: Date.now() }
  const moved = { ...original, status: 'pending', next_at: Date.now() + 1200000 }
  const revised = { ...original, content: 'Check revised draft' }
  const writes: string[] = []
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    await p.route('**/client/schedules', r => r.fulfill({ json: { schedules: [original] } }))
    await p.route('**/client/schedules/877', r => {
      writes.push(r.request().method())
      return r.fulfill({ json: { ...revised, status: 'pending', next_at: r.request().postDataJSON().at } })
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.inbox-button').first().click()
    const panel = p.locator('.inbox-panel')
    await panel.getByRole('tab', { name: 'Reminders' }).click()
    const row = panel.locator('.reminder-row', { hasText: original.content })
    const later = row.getByRole('button', { name: 'Later', exact: true })
    const choice = p.getByRole('menuitem', { name: /In 20 minutes/ })
    await later.click()
    await choice.focus()
    f.hub.events.send('SCHEDULE_UPDATE', moved)
    await row.getByRole('button', { name: 'Cancel reminder' }).waitFor()
    await choice.waitFor({ state: 'detached' })
    await p.keyboard.press('Enter')
    expect(writes).toEqual([])
    // It fires again. A newly opened menu on the same row is still actionable.
    f.hub.events.send('SCHEDULE_UPDATE', revised)
    const updated = panel.locator('.reminder-row', { hasText: revised.content })
    await updated.getByRole('button', { name: 'Later', exact: true }).click()
    const response = p.waitForResponse('**/client/schedules/877')
    await choice.click()
    await (await response).finished()
    await updated.getByRole('button', { name: 'Cancel reminder' }).waitFor()
    expect(await row.count()).toBe(0)
    expect(writes).toEqual(['PATCH'])
  } finally { await p.context().close() }
})

test.skipIf(!ready)('a delayed Later reply cannot recreate a reminder already dismissed elsewhere', async () => {
  const p = await f.page('desktop')
  const r = { id: '876', kind: 'reminder', channel_id: f.demo.website.id, content: 'Snooze target', status: 'done', created_at: Date.now() }
  const hold = Promise.withResolvers<void>()
  await p.route('**/client/schedules', route => route.fulfill({ json: { schedules: [r] } }))
  await p.route('**/client/schedules/876', async route => {
    await hold.promise
    await route.fulfill({ json: { ...r, status: 'pending', next_at: Date.now() + 1200000 } })
  })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.inbox-button').first().click()
    const panel = p.locator('.inbox-panel')
    await panel.getByRole('tab', { name: 'Reminders' }).click()
    await panel.getByRole('button', { name: 'Later', exact: true }).click()
    const sent = p.waitForRequest('**/client/schedules/876')
    await p.getByRole('menuitem', { name: /In 20 minutes/ }).click()
    expect((await sent).method()).toBe('PATCH')
    f.hub.events.send('SCHEDULE_UPDATE', { ...r, status: 'dismissed' })
    await panel.getByText('No reminders').waitFor()
    const answer = p.waitForResponse('**/client/schedules/876')
    hold.resolve()
    await (await answer).finished()
    await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(await panel.getByText('Snooze target').count()).toBe(0)
  } finally { hold.resolve(); await p.context().close() }
})

for (const size of ['desktop', 'phone'] as const) for (const theme of ['dark', 'vocorum']) {
  test.skipIf(!ready)(`Inbox saved targets and focus, ${size} ${theme}`, async () => {
    const p = await f.page(size, { theme })
    const channel_id = f.demo.website.id
    const scheduled = { id: '861', kind: 'reminder', channel_id, message_id: null, content: 'Original reminder', status: 'done', created_at: Date.now() }
    const saved = (id: string, content: string) => ({ channel: { id: channel_id, name: 'website' }, message: { id, channel_id, content, author: { id: f.owner, username: 'Sample' }, timestamp: new Date().toISOString(), attachments: [], embeds: [] }, saved_at: new Date().toISOString() })
    const finish = Promise.withResolvers<void>()
    let deletes = 0
    await p.route('**/client/overview', r => r.fulfill({ json: { sessions: [], machines: [] } }))
    await p.route('**/client/inbox', r => r.fulfill({ json: { mentions: [] } }))
    await p.route('**/client/schedules', r => r.fulfill({ json: { schedules: [scheduled] } }))
    await p.route('**/client/schedules/861', async r => {
      deletes++
      await finish.promise
      await r.fulfill({ json: {} })
    })
    await p.route('**/client/bookmarks', r => r.fulfill({ json: { bookmarks: [saved('862', 'First save'), saved('863', 'Second save')] } }))
    const capture = async (name: string) => {
      const folder = process.env['SAVED_SHOTS']
      if (folder) await p.screenshot({ path: `${folder}/${size}-${theme}-${name}.png`, animations: 'disabled' })
    }
    const settle = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.inbox-button').first().click()
      const panel = p.locator('.inbox-panel')
      // A phone's Inbox is Discord's Notifications page (19 Dec): no tabs, only due reminders on it; every
      // reminder and the bookmarks are on the pages its head opens.
      const head = (name: string) => panel.locator('.panel-head').getByRole('button', { name, exact: true })
      if (size === 'phone') await head('Reminders').click()
      else await panel.getByRole('tab', { name: 'Reminders' }).click()
      const row = (text: string) => panel.locator('.reminder-row', { hasText: text })
      const done = row('Original reminder').getByRole('button', { name: 'Done', exact: true })
      await done.waitFor()
      const reply = p.waitForResponse('**/client/schedules/861')
      await done.evaluate((el: HTMLButtonElement) => { el.click(); el.click() })
      await expect.poll(() => deletes).toBeGreaterThan(0)
      f.hub.events.send('SCHEDULE_UPDATE', { ...scheduled, content: 'Replacement reminder', status: 'pending', next_at: Date.now() + 3600000 })
      await row('Replacement reminder').waitFor()
      finish.resolve()
      await (await reply).finished()
      await settle()
      await capture('late')
      expect.soft(deletes).toBe(1)
      expect.soft(await row('Replacement reminder').count()).toBe(1)
      if (size === 'desktop') await panel.getByRole('tab', { name: 'Bookmarks' }).click()
      else {
        await panel.locator('.panel-back').first().tap()
        await head('Bookmarks').click()
      }
      const first = row('First save')
      // A phone's Remind Me is in the menu a hold on the bookmark opens.
      if (size === 'phone') {
        await holdRow(first)
        await p.locator('.sheet[role=menu]').getByRole('menuitem', { name: 'Remind Me', exact: true }).click()
      } else await first.getByRole('button', { name: 'Remind me' }).click()
      const choice = p.getByRole('menuitem', { name: /In 20 minutes/ })
      await choice.waitFor()
      f.hub.events.send('SAVED_MESSAGE_CREATE', saved('862', 'Updated save'))
      await row('Updated save').waitFor()
      await p.waitForTimeout(350)
      await capture('replaced')
      expect.soft(await choice.count()).toBe(0)
      if (await choice.count()) await p.keyboard.press('Escape')
      await p.waitForTimeout(350)
      const second = row('Second save').locator('.reminder-main'), list = panel.locator('.panel-body[data-live-rows]').first()
      // The keyboard's (or the app's) focus on the row: a menu clicked away gives back a click's focus.
      await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await row('Updated save').locator('.reminder-main').focus()
      f.hub.events.send('SAVED_MESSAGE_DELETE', { message_id: '862' })
      await row('Updated save').waitFor({ state: 'detached' })
      await settle()
      await capture('removed')
      // Its list holds the place, not the next row's control: a key still down would open that one (live-rows.ts).
      expect.soft(await list.evaluate(el => document.activeElement === el)).toBe(true)
      f.hub.events.send('SCHEDULE_UPDATE', { ...scheduled, status: 'dismissed' })
      await second.focus()
      f.hub.events.send('SAVED_MESSAGE_DELETE', { message_id: '863' })
      await second.waitFor({ state: 'detached' })
      await settle()
      // The last row gone, the list still holds the place.
      expect.soft(await list.evaluate(el => document.activeElement === el)).toBe(true)
      if (size === 'phone') await panel.locator('.panel-back').first().tap()
      else await panel.getByRole('tab', { name: 'For you' }).click()
      await panel.getByText("You're all caught up", { exact: true }).waitFor()
      await capture('empty')
    } finally { finish.resolve(); await p.context().close() }
  }, 30000)
}
