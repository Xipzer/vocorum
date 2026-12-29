import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator } from 'playwright-core'
import { ready, shots, stage, startFold, type Fold } from './fold-kit.ts'
import { holdRow } from './hold-in-view.ts'
import { wholeState } from './helpers.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })
// A phone's Inbox has no tabs (as Discord's Notifications): For you is its one page, so there is no tab to pick.
const forYou = (panel: Locator, size: string) => size === 'phone' ? Promise.resolve() : panel.getByRole('tab', { name: 'For you' }).click()

test.skipIf(!ready)('a reminder in an inaccessible channel cannot navigate away from the current draft', async () => {
  const p = await f.page('desktop')
  try {
    await p.route('**/client/schedules', r => r.fulfill({ json: { schedules: [{ id: '509', kind: 'reminder', channel_id: '999', content: 'Archived reminder', status: 'done', created_at: Date.now() }] } }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.inbox-button').first().click()
    const panel = p.locator('.inbox-panel')
    await panel.getByRole('tab', { name: 'Reminders' }).click()
    const row = panel.locator('.reminder-row', { hasText: 'Archived reminder' })
    await row.waitFor()
    expect(await row.locator('.reminder-main').isDisabled()).toBe(true)
    expect(await row.getByRole('button', { name: 'Done', exact: true }).isEnabled()).toBe(true)
  } finally { await p.context().close() }
})

test.skipIf(!ready)('a due reminder opens its own server without changing the first draft', async () => {
  const garden = await f.hub.store.addGuild('Garden')
  await f.hub.reload()
  const channel = (await f.hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: garden.id, type: 0 } })).id
  for (const size of ['phone','desktop'] as const) for (const theme of ['vocorum','dark']) {
    const p = await f.page(size, { theme })
    try {
      await p.route('**/client/overview*', r => r.fulfill({ json: { sessions: [], machines: [] } }))
      await p.route('**/client/state', async r => {
        const response = await wholeState(r)
        await r.fulfill({ response, json: { ...await response.json(), mentions: {} } })
      })
      await p.route('**/client/schedules', r => r.fulfill({ json: { schedules: [{ id: '93', kind: 'reminder', channel_id: channel, content: 'Check garden', status: 'done', created_at: Date.now() }] } }))
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const draft = p.locator('.composer textarea').first()
      await draft.fill('Keep in first server')
      if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      const bell = p.locator('.inbox-button').first()
      await expect.poll(() => bell.locator('.num').textContent()).toBe('1')
      await bell.click()
      if (size !== 'phone') await p.locator('.inbox-panel').getByRole('tab', { name: 'Reminders' }).click()
      await p.locator('.reminder-main', { hasText: 'Check garden' }).click()
      await p.locator('.chat-title', { hasText: 'general' }).waitFor()
      expect(await draft.inputValue()).toBe('')
      await p.evaluate(id => { location.hash = `#/c/${id}` }, f.demo.kimaki.id)
      await expect.poll(() => draft.inputValue()).toBe('Keep in first server')
      if (stage) await p.screenshot({ path: `${shots}/${stage}-${size}-${theme}-return.png`, animations: 'disabled' })
    } finally { await p.context().close() }
  }
}, 60000)

for (const size of ['desktop','phone'] as const) for (const theme of ['vocorum','dark']) {
  test.skipIf(!ready)(`live saved items win delayed reads and actions, ${size} ${theme}`, async () => {
    const p = await f.page(size, { theme })
    const hold = Promise.withResolvers<void>()
    const removal = Promise.withResolvers<void>()
    const schedule = { id: '91', kind: 'reminder', channel_id: f.demo.website.id, content: 'Review tomorrow', status: 'done', created_at: Date.now() }
    const saved = { channel: { id: f.demo.website.id, name: 'website' }, message: { id: '92', channel_id: f.demo.website.id, author: { id: f.owner, username: 'Sample' }, content: 'First version', timestamp: new Date().toISOString(), attachments: [], embeds: [] }, saved_at: new Date().toISOString() }
    await p.route('**/client/schedules', async r => { await hold.promise; await r.fulfill({ json: { schedules: [schedule] } }) })
    await p.route('**/client/bookmarks', r => r.fulfill({ json: { bookmarks: [saved] } }))
    await p.route('**/client/bookmarks/*/92', async r => { await removal.promise; await r.fulfill({ status: 503, json: { error: 'Delayed removal' } }) })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.inbox-button').first().click()
      const panel = p.locator('.inbox-panel')
      // A phone's page lists only due reminders; the rest, and bookmarks, are a page each from its head.
      if (size === 'phone') await panel.locator('.panel-head').getByRole('button', { name: 'Reminders' }).click()
      else await panel.getByRole('tab', { name: 'Reminders' }).click()
      f.hub.events.send('SCHEDULE_UPDATE', { ...schedule, content: 'Latest choice', status: 'pending', next_at: Date.now() + 3600000 })
      await panel.getByText('Latest choice').waitFor()
      const late = p.waitForResponse('**/client/schedules')
      hold.resolve()
      await (await late).finished()
      await panel.getByRole('status', { name: 'Loading inbox' }).waitFor({ state: 'detached' })
      if (stage) await p.screenshot({ path: `${shots}/${stage}-${size}-${theme}-reminders.png`, animations: 'disabled' })
      expect.soft(await panel.getByText('Review tomorrow').count()).toBe(0)
      expect.soft(await panel.getByText('Latest choice').count()).toBe(1)
      // A phone's bookmark offers Remove Bookmark in the menu a hold on it opens.
      if (size === 'desktop') await panel.getByRole('tab', { name: 'Bookmarks' }).click()
      else {
        await p.goBack()
        await panel.locator('.panel-head').getByRole('button', { name: 'Bookmarks' }).click()
        await holdRow(panel.locator('.reminder-row', { has: p.getByRole('button', { name: /^Actions for bookmark/ }) }))
      }
      const sent = p.waitForRequest('**/client/bookmarks/*/92')
      if (size === 'desktop') await panel.getByRole('button', { name: 'Remove bookmark' }).click()
      else await p.locator('.sheet[role=menu]').getByRole('menuitem', { name: 'Remove Bookmark', exact: true }).tap()
      await sent
      f.hub.events.send('SAVED_MESSAGE_CREATE', { ...saved, message: { ...saved.message, content: 'Updated bookmark' } })
      await panel.getByText('Updated bookmark', { exact: false }).waitFor()
      const failed = p.waitForResponse('**/client/bookmarks/*/92')
      removal.resolve()
      await (await failed).finished()
      await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      if (stage) await p.screenshot({ path: `${shots}/${stage}-${size}-${theme}-bookmarks.png`, animations: 'disabled' })
      expect(await panel.getByText('Updated bookmark', { exact: false }).count()).toBe(1)
    } finally { hold.resolve(); removal.resolve(); await p.context().close() }
  })
}

for (const size of ['phone', 'desktop'] as const) for (const theme of ['vocorum', 'dark'] as const) {
  test.skipIf(!ready)(`a late decision cannot cross account or authority changes, ${size} ${theme}`, async () => {
    const p = await f.page(size, { theme })
    const gate = Promise.withResolvers<void>()
    let owner = true, changed = false, overdue = false
    const row = { id: '399', status: 'pending', origin: 'fixture', created_at: Date.now(), expires_at: Date.now() + 60000 }
    await p.route('**/client/state', async r => {
      const response = await wholeState(r)
      const state = await response.json()
      state.hub_owner = owner
      if (changed) state.me.id = '390'
      await r.fulfill({ response, json: state })
    })
    await p.route('**/client/requests', r => r.fulfill({ json: { requests: [{ ...row, summary: changed ? 'Second account' : 'First account', expires_at: overdue ? 1 : row.expires_at }] } }))
    await p.route('**/client/requests/399/deny', async r => { await gate.promise; await r.fulfill({ json: {} }) })
    const refresh = () => f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.inbox-button').first().click()
      const panel = p.locator('.inbox-panel')
      await forYou(panel, size)
      const deny = panel.getByRole('button', { name: 'Deny' })
      const sent = p.waitForRequest('**/client/requests/399/deny')
      await deny.click()
      await sent
      owner = false
      refresh()
      await panel.locator('.request-card').waitFor({ state: 'detached' })
      owner = changed = true
      refresh()
      // A different viewer starts at the chooser. The previous viewer's
      // open panel must disappear before the new one can act on this id.
      await p.waitForFunction(() => location.hash === '#/channels')
      await panel.waitFor({ state: 'detached' })
      await p.locator('.inbox-button').first().click()
      await forYou(panel, size)
      await panel.getByText('Second account').waitFor()
      expect(await panel.getByText('First account').count()).toBe(0)
      expect(await deny.isEnabled()).toBe(true)
      const late = p.waitForResponse('**/client/requests/399/deny')
      gate.resolve()
      await (await late).finished()
      await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      expect(await deny.isEnabled()).toBe(true)
      overdue = true
      refresh()
      await panel.locator('.request-card').waitFor({ state: 'detached' })
      expect(await deny.count()).toBe(0)
    } finally { gate.resolve(); await p.context().close() }
  })
}

test.skipIf(!ready)('two independent browser windows submit one denial each and the hub refuses the duplicate', async ({ onTestFinished }) => {
  // A real decision stays in the Inbox, including after a reload. Keep it out
  // of the empty-list fixtures shared by the other tests in this file.
  const f = await startFold()
  onTestFinished(() => f.stop())
  const item = await f.hub.requests.create({ method: 'POST', route: `/client/guilds/${f.demo.website.guildId}/invites`, body: { username: 'sampleguest' }, reason: 'Two windows', origin: 'fixture' })
  const pages = [await f.page('desktop'), await f.page('desktop', { theme: 'dark' })]
  const gate = Promise.withResolvers<void>()
  const url = `**/client/requests/${item.id}/deny`
  try {
    const results = await Promise.all(pages.map(async p => {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.inbox-button').first().click()
      const panel = p.locator('.inbox-panel')
      await panel.getByRole('tab', { name: 'For you' }).click()
      await p.route(url, async r => { await gate.promise; await r.continue() })
      const sent = p.waitForRequest(url)
      const reply = p.waitForResponse(url)
      await panel.getByRole('button', { name: 'Deny' }).click()
      await sent
      return { reply, panel }
    }))
    gate.resolve()
    expect((await Promise.all(results.map(async r => (await r.reply).status()))).sort()).toEqual([200, 409])
    for (const { panel } of results) {
      await panel.locator('.request-card.denied').waitFor()
      expect(await panel.locator('.request-actions').count()).toBe(0)
    }
  } finally { gate.resolve(); await Promise.all(pages.map(p => p.context().close())) }
})

for (const size of ['desktop', 'phone'] as const) for (const theme of ['vocorum', 'dark'] as const) {
  test.skipIf(!ready)(`latest unread position wins delayed badge counts, ${size} ${theme}`, async () => {
    const p = await f.page(size, { theme })
    const channel = f.demo.website.id
    const latest = await f.demo.website.send('Read through this message')
    const gate = Promise.withResolvers<void>()
    let reads = 0
    // With the chat's messages at hand (read ahead) the page counts by itself, and asks for no count.
    await p.route(`**/client/channels/${channel}/messages*`, r => r.abort())
    await p.route(`**/client/inbox?channel_id=${channel}`, async r => {
      const first = ++reads === 1
      if (first) await gate.promise
      await r.fulfill({ json: { mentions: Array.from({ length: first ? 3 : 2 }, (_, i) => ({ read: false, message: { id: String(3 + i) } })) } })
    })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      const bell = p.locator('.inbox-button').first()
      await bell.waitFor()
      const count = () => bell.locator('.num').allTextContents().then(items => Number(items[0] ?? 0))
      const initial = await count()
      const ack = (at: string) => f.hub.events.send('MESSAGE_ACK', { channel_id: channel, message_id: at, manual: true })
      ack('1')
      await expect.poll(() => reads, { timeout: 5000 }).toBe(1)
      ack('2')
      await expect.poll(() => count(), { timeout: 2500 }).toBe(initial + 2)
      const late = p.waitForResponse(`**/client/inbox?channel_id=${channel}`)
      gate.resolve()
      await (await late).finished()
      f.hub.events.send('MESSAGE_ACK', { channel_id: channel, message_id: latest.id, manual: false })
      await expect.poll(count).toBe(initial)
    } finally { gate.resolve(); await p.context().close() }
  })

  test.skipIf(!ready)(`already handled request stays locked through reconciliation, ${size} ${theme}`, async () => {
    const p = await f.page(size, { theme })
    const row = { id: '302', summary: 'Review an invitation', origin: 'Fixture', created_at: Date.now(), expires_at: Date.now() + 60000 }
    const gate = Promise.withResolvers<void>()
    let posts = 0
    await p.route('**/client/requests', async r => {
      const decided = posts > 0
      if (decided) await gate.promise
      await r.fulfill({ json: { requests: [{ ...row, status: decided ? 'approved' : 'pending', decided_at: decided ? Date.now() : null }] } })
    })
    await p.route('**/client/requests/302/deny', async r => {
      posts++
      await r.fulfill({ status: 409, json: { error: 'This request is approved' } })
    })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.inbox-button').first().click()
      const panel = p.locator('.inbox-panel')
      await forYou(panel, size)
      const deny = panel.getByRole('button', { name: 'Deny' })
      await deny.waitFor()
      const refresh = p.waitForRequest('**/client/requests')
      await deny.click()
      await refresh
      expect(await deny.isDisabled()).toBe(true)
      gate.resolve()
      await panel.locator('.request-card.approved').waitFor()
      expect(await panel.locator('.request-actions, .request-card [role=alert]').count()).toBe(0)
      expect(posts).toBe(1)
    } finally { gate.resolve(); await p.context().close() }
  })

  test.skipIf(!ready)(`decision survives a tab change and delayed refresh, ${size} ${theme}`, async () => {
    const p = await f.page(size, { theme })
    const pending = { id: '301', status: 'pending', summary: 'Review the sample invite', origin: 'Fixture', created_at: Date.now(), expires_at: Date.now() + 60000 }
    const done = { ...pending, status: 'denied', decided_at: Date.now() }
    const gate = Promise.withResolvers<void>()
    const refreshed = Promise.withResolvers<void>()
    let posts = 0
    await p.route('**/client/requests', async r => {
      if (posts) await refreshed.promise
      await r.fulfill({ json: { requests: [pending] } })
    })
    await p.route('**/client/requests/301/deny', async r => {
      posts++
      await gate.promise
      await r.fulfill({ json: {} })
    })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.inbox-button').first().click()
      const panel = p.locator('.inbox-panel')
      const deny = panel.getByRole('button', { name: 'Deny' })
      await forYou(panel, size)
      await deny.click()
      await expect.poll(() => posts).toBe(1)
      // A phone has no other tab: it leaves the page for Bookmarks and comes Back, which draws it again.
      if (size === 'phone') {
        await panel.locator('.panel-head').getByRole('button', { name: 'Bookmarks' }).click()
        await panel.locator('.panel-title', { hasText: 'Bookmarks' }).waitFor()
        await p.goBack()
        await panel.locator('.panel-title', { hasText: 'Notifications' }).waitFor()
      } else {
        await panel.getByRole('tab', { name: 'Mentions' }).click()
        await panel.getByRole('tab', { name: 'For you' }).click()
      }
      expect.soft(await deny.isDisabled()).toBe(true)
      await deny.evaluate(el => (el as HTMLElement).click())
      const read = p.waitForRequest('**/client/requests')
      gate.resolve()
      await read
      f.hub.events.send('REQUEST_UPDATE', done)
      await panel.locator('.request-card.denied').waitFor()
      const arrived = p.waitForResponse('**/client/requests')
      refreshed.resolve()
      await (await arrived).finished()
      await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      if (stage) await p.screenshot({ path: `${shots}/${stage}-decision-${size}-${theme}.png`, animations: 'disabled' })
      expect.soft(posts).toBe(1)
      expect(await deny.count()).toBe(0)
      expect(await panel.locator('.request-card.denied').count()).toBe(1)
    } finally { gate.resolve(); refreshed.resolve(); await p.context().close() }
  })
}

for (const [size, endpoint, tab] of [
  ['desktop', 'bookmarks', 'Bookmarks'], ['desktop', 'schedules', 'Reminders'],
  ['phone', 'requests', 'For you'], ['tablet', 'bookmarks', 'For you'],
] as const) {
  test.skipIf(!ready)(`${size}: ${endpoint} must finish before Inbox says it is empty`, async () => {
    const touch = size !== 'desktop'
    const p = await f.page(size === 'tablet' ? { width: 1024, height: 768 } : size, {}, { touch, ios: touch })
    let release = () => {}, fail = true
    const hold = new Promise<void>(resolve => { release = resolve })
    await p.route('**/client/overview', r => r.fulfill({ json: { sessions: [], machines: [] } }))
    await p.route('**/client/inbox', r => r.fulfill({ json: { mentions: [] } }))
    await p.route(`**/client/${endpoint}`, async r => {
      await hold
      if (fail) await r.fulfill({ status: 503, json: { error: 'Unavailable' } })
      else await r.fulfill({ json: { [endpoint]: [] } })
    })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.inbox-button').first().click()
      const panel = p.locator('.inbox-panel')
      // A touch tablet's Inbox is the phone's page too, in the bell's popover (Navigation's iPad policy).
      if (size === 'desktop') {
        await panel.getByRole('tab', { name: 'Mentions' }).click()
        await panel.getByText('No mentions').waitFor()
        await panel.getByRole('tab', { name: tab }).click()
      }
      const empty = panel.getByText(tab === 'For you' ? "You're all caught up" : `No ${tab.toLowerCase()}`)
      const capture = async (key: string) => {
        if (!stage) return
        for (const theme of ['vocorum', 'dark']) {
          await p.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
          await panel.screenshot({ path: `${shots}/${stage}-${size}-${endpoint}-${key}-${theme}.png`, animations: 'disabled' })
        }
      }
      await capture('pending')
      expect(await empty.count()).toBe(0)
      await panel.getByRole('status', { name: 'Loading inbox' }).waitFor()
      release()
      const retry = panel.getByRole('button', { name: 'Retry' })
      await retry.waitFor()
      await capture('error')
      expect(await empty.count()).toBe(0)
      fail = false
      await retry.click()
      await empty.waitFor()
    } finally { release(); await p.context().close() }
  }, 30000)
}

for (const size of ['desktop', 'phone', 'tablet'] as const) {
  test.skipIf(!ready)(`${size}: Inbox distinguishes a pending read, a failure and a confirmed empty list`, async () => {
    const touch = size !== 'desktop'
    const p = await f.page(size === 'tablet' ? { width: 1024, height: 768 } : size, {}, { touch, ios: touch })
    let release: () => void = () => {}
    const delay = new Promise<void>(resolve => { release = resolve })
    let first = true
    await p.route('**/client/overview', r => r.fulfill({ json: { sessions: [], machines: [] } }))
    await p.route('**/client/inbox', async r => {
      await delay
      if (first) {
        first = false
        await r.fulfill({ status: 503, json: { error: 'Inbox temporarily unavailable' } })
      } else await r.fulfill({ json: { mentions: [] } })
    })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      const trigger = p.locator('.inbox-button').first()
      if (touch) await trigger.tap()
      else await trigger.click()
      const panel = p.locator('.inbox-panel')
      const capture = async (key: string) => {
        if (!stage) return
        for (const theme of ['vocorum', 'dark']) {
          await p.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
          await panel.screenshot({ path: `${shots}/inbox-${stage}-${key}-${size}-${theme}.png`, animations: 'disabled' })
        }
      }
      // A phone's and a touch tablet's Inbox is For you alone (no tabs; the tablet's in the bell's popover,
      // Navigation's iPad policy): its page says pending, failed and empty itself.
      const phone = size !== 'desktop'
      if (phone) await panel.locator('.panel-body.notifications').waitFor()
      else await panel.getByRole('tab', { name: 'For you', selected: true }).waitFor()
      await capture('pending')
      const loading = panel.getByRole('status', { name: 'Loading inbox' })
      const empty = panel.getByText(phone ? "You're all caught up" : 'No mentions')
      await expect.poll(() => loading.count()).toBe(1)
      if (!phone) await panel.getByRole('tab', { name: 'Mentions' }).click()
      expect(await empty.count()).toBe(0)
      await expect.poll(() => loading.count()).toBe(1)
      release()
      const retry = panel.getByRole('button', { name: 'Retry' })
      await retry.waitFor()
      expect(await empty.count()).toBe(0)
      await retry.click()
      await empty.waitFor()
      if (!phone) await panel.getByRole('tab', { name: 'For you' }).click()
      await panel.getByText("You're all caught up").waitFor()
      expect(await loading.count()).toBe(0)
      await capture('empty')
    } finally { release(); await p.context().close() }
  }, 60_000)
}

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${size}: with the hub out of reach the mentions he has stay, and only the app says that it is away`, async () => {
  await f.demo.kimaki.send(`<@${f.owner}> the preview is up`)
  const p = await f.page(size)
  try {
    const hub = await hubGap(f, p)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
    const panel = p.locator('.inbox-panel'), mention = panel.getByText('the preview is up').first()
    const open = async () => {
      await p.locator('.inbox-button:visible').first()[size === 'phone' ? 'tap' : 'click']()
      if (size === 'desktop') await panel.getByRole('tab', { name: 'Mentions' }).click()
    }
    await open()
    await mention.waitFor()
    if (size === 'phone') await p.goBack(); else await p.keyboard.press('Escape')
    await panel.waitFor({ state: 'detached' })
    await hub.away()
    await p.locator('.offline-notice').first().waitFor()
    await open()
    await mention.waitFor()
    await p.waitForTimeout(500)
    expect(await panel.getByRole('alert').count()).toBe(0)
    await f.demo.kimaki.send(`<@${f.owner}> and the notes are in`)
    await hub.back()
    await panel.getByText('and the notes are in').first().waitFor()
    expect(await mention.isVisible()).toBe(true)
  } finally { await p.context().close() }
}, 60_000)
