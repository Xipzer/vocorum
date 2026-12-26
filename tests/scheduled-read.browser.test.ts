// The real drawer with intercepted requests and events. A lost create is
// represented by a row present only in the next GET. Never submit a schedule.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type WebSocketRoute } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, webDir } from './fold-kit.ts'

const check = test.skipIf(!behaviour)
const origin = 'http://127.0.0.1:9876'
const guild = { id: '510001', name: 'Garden' }
const home = { id: '510011', guild_id: guild.id, type: 0, name: 'home', position: 0 }
const other = { ...home, id: '510012', name: 'other', position: 1 }
const device = { id: '8', name: 'Fixture' }
const me = { id: '510002', username: 'Reader' }
const now = Date.now()
const known = { id: '701', kind: 'message', status: 'pending', channel_id: home.id, content: 'Known message', created_at: now,
  next_at: now + 3600000, last_run_at: null, last_result: null, cron: null, message_id: null }
const found = { ...known, id: '702', content: 'Recovered message' }
const sibling = { ...known, id: '703', channel_id: other.id, content: 'Other channel' }
const reminder = { ...known, id: '704', kind: 'reminder', content: 'Reminder note' }
const due = { ...reminder, status: 'done', next_at: null, last_run_at: now - 60000, last_result: 'reminded' }
type Result = (typeof known | typeof due)[] | 'denied' | 'offline'
const errors: string[] = []
let browser: Browser
beforeAll(async () => {
  if (!behaviour) return
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? fs.readdirSync(cache).sort().reverse()
    .map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f))
  browser = engine === 'webkit' ? await webkit.launch({ executablePath: webkit.executablePath() }) as unknown as Browser : await chromium.launch({ executablePath })
})
afterEach(async () => {
  for (const ctx of browser?.contexts() ?? []) await ctx.close()
  expect(errors.splice(0)).toEqual([])
})
afterAll(async () => { await browser?.close() })

async function fixture(phone: boolean, initial: Result = [], cancel?: string, snooze = false,
  reply?: (at: number, body: { expect?: unknown } | undefined) => { status: number; json: object }, routines: object[] = []) {
  const ctx = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce', hasTouch: phone,
    viewport: phone ? { width: 390, height: 844 } : { width: 1340, height: 900 } })
  let ws: WebSocketRoute, seq = 0, viewer = me, reads = 0
  // A read that broke off is asked for once more by itself before the page says so: that one breaks off too.
  let again = 0
  let channels = [home, other]
  // Initial state and HELLO each load the inbox before the user opens anything.
  const startup = 2
  const writes: string[] = []
  const moves: number[] = []
  const bodies: unknown[] = []
  const replies = new Map<number, (result: Result) => void>()
  const deletion = Promise.withResolvers<void>()
  const access = Promise.withResolvers<void>()
  let checking = false
  const send = (t: string, d: unknown) => ws.send(JSON.stringify({ t, d, s: ++seq }))
  await ctx.routeWebSocket('**/*', socket => {
    if (socket.url() !== 'ws://127.0.0.1:9876/client/events') { errors.push('wrong socket'); return socket.close() }
    ws = socket
    send('HELLO', {})
  })
  await ctx.route('**/*', async r => {
    const req = r.request(), url = new URL(req.url()), key = url.pathname
    const reject = () => { errors.push(req.method() + ' ' + key); return r.abort() }
    if (url.origin !== origin) return reject()
    if (req.method() !== 'GET') {
      if (cancel && req.method() === (snooze ? 'PATCH' : 'DELETE') && key === `/client/schedules/${cancel}` && !url.search) {
        writes.push(key)
        const body = req.postData() ? req.postDataJSON() : undefined
        bodies.push(body)
        const at = snooze ? body.at : undefined
        if (snooze) moves.push(at)
        await deletion.promise
        if (reply) return r.fulfill(reply(at, body))
        if (snooze) return r.fulfill({ json: { ...due, status: 'pending', next_at: at } })
        return r.fulfill({ json: { cancelled: cancel } })
      }
      return reject()
    }
    if (!key.startsWith('/client/')) {
      const file = path.resolve(webDir, key === '/' ? 'index.html' : key.slice(1))
      return file.startsWith(webDir + path.sep) && fs.existsSync(file) ? r.fulfill({ path: file }) : r.fulfill({ status: 404 })
    }
    if (/^\/client\/x\/[a-z0-9-]+\/state$/.test(key) && !url.search) return r.fulfill({ status: 404, json: {} })
    if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
    if (key === '/client/me') return r.fulfill({ json: { user: viewer, device } })
    if (key === '/client/state' && checking) await access.promise
    if (key === '/client/state') return r.fulfill({ json: { me: viewer, device, guild, guilds: [guild], bot: { id: '510004' },
      users: [viewer], hub_owner: false, machines: [], channels, threads: [], commands: [], features: [],
      read: {}, roles: {}, members: {}, favourites: [] } })
    if (key === '/client/schedules' && !url.search) {
      if (again) { again--; return r.abort() }
      const id = ++reads
      const result = id <= startup ? initial : await new Promise<Result>(resolve => replies.set(id - startup, resolve))
      if (result === 'offline') { again++; return r.abort() }
      if (result === 'denied') return r.fulfill({ status: 403, json: { error: 'Private refusal detail' } })
      return r.fulfill({ json: { schedules: result } })
    }
    if (key === `/client/channels/${home.id}`) {
      const channel = channels.find(c => c.id === home.id)
      return channel ? r.fulfill({ json: channel }) : r.fulfill({ status: 403, json: {} })
    }
    if (key === `/client/channels/${home.id}/pins` || [home, other].some(c => key === `/client/channels/${c.id}/messages`)) return r.fulfill({ json: { messages: [] } })
    if ([home, other].some(c => key === `/client/threads/${c.id}/live`)) return r.fulfill({ json: { runs: [] } })
    if (key === '/client/discord-copy') return r.fulfill({ json: { hub: false, channels: {} } })
    if (key === '/client/routines' && routines.length) return r.fulfill({ json: { machines: [{ machine: 'studio', routines }] } })
    if (!/^\/client\/(overview|inbox|bookmarks|routines|hub\/update|avatars\/51000[23])$/.test(key)) return reject()
    return r.fulfill({ json: { machines: [], sessions: [], bookmarks: [], mentions: [], items: [], links: [] } })
  })
  const p = await ctx.newPage()
  p.setDefaultTimeout(3500)
  p.on('pageerror', error => errors.push(error.message))
  const ready = p.waitForRequest('**/client/schedules')
  await p.goto(`${origin}/#/c/${home.id}`)
  await ready
  await p.locator('.chat-header').waitFor()
  const frames = () => p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await expect.poll(() => reads).toBe(startup)
  await expect.poll(() => again, { timeout: 3000 }).toBe(0)
  await frames()
  const panel = p.locator('.agents-panel')
  const list = p.locator('.scheduled-list'), empty = list.getByText('Nothing scheduled', { exact: true })
  const status = list.locator('[role=status]'), alert = list.locator('[role=alert]')
  const retry = alert.getByRole('button', { name: 'Retry' })
  const open = async () => {
    if (!await panel.count()) await p.locator('.agents-button').first().evaluate(el => (el as HTMLElement).click())
    if (!await list.count()) await panel.getByRole('tab', { name: 'Scheduled' }).click()
    await list.waitFor()
    await frames()
  }
  const answer = async (id: number, result: Result) => {
    await expect.poll(() => replies.has(id), { timeout: 2000 }).toBe(true)
    const settled = result === 'offline' ? p.waitForEvent('requestfailed', req => req.url() === origin + '/client/schedules')
      : p.waitForResponse('**/client/schedules').then(res => res.finished())
    replies.get(id)!(result)
    await settled
    await frames()
  }
  const verify = async (expected: number, deletes = 0) => {
    await frames()
    expect(reads - startup).toBe(expected)
    expect(writes).toEqual(Array(deletes).fill(`/client/schedules/${cancel}`))
    expect(await p.getByText('Private refusal detail').count()).toBe(0)
  }
  return { p, panel, list, status, alert, retry, empty, open, answer, verify, frames, writes, deletion, moves, bodies,
    pauseAccess: async () => {
      checking = true
      const request = p.waitForRequest('**/client/state*')
      send('ACCESS_CHANGED', { guild_id: guild.id })
      await request
      return () => access.resolve()
    },
    event: (row: typeof known) => send('SCHEDULE_UPDATE', row),
    refresh: () => send('GUILD_CREATE', guild),
    reconnect: () => ws.close({ code: 1001, reason: 'Reconnect' }),
    access: (allowed: boolean) => { channels = allowed ? [home, other] : [other]; send('ACCESS_CHANGED', { guild_id: guild.id }) },
    changeViewer: () => {
      viewer = { ...me, id: '510003' }
      channels = [{ ...home, name: 'replacement' }, other]
      send('GUILD_CREATE', guild)
    } }
}

check('Scheduled scope: changing the desktop chat cannot redirect a pending read', async () => {
  const f = await fixture(false, [known, sibling])
  await f.p.locator('.scheduled-link').click()
  await f.status.waitFor()
  await f.p.evaluate(id => { location.hash = `#/c/${id}` }, other.id)
  await f.p.getByPlaceholder('Message #other').waitFor()
  await f.verify(1)
  await f.answer(1, 'denied')
  expect(await f.list.locator('.schedule-scope').innerText()).toContain('#home')
  expect(await f.list.getByText(sibling.content).count()).toBe(0)
  await f.retry.click()
  await f.answer(2, [found, sibling])
  expect(await f.list.getByText(found.content).count()).toBe(1)
  expect(await f.list.getByText(sibling.content).count()).toBe(0)
  await f.verify(2)
}, 15000)

check('Scheduled scope: Pins still closes when its channel is lost', async () => {
  const f = await fixture(false, [known])
  await f.p.getByRole('button', { name: 'Pinned Messages', exact: true }).click()
  const pins = f.p.locator('.pins-panel')
  await pins.waitFor()
  f.access(false)
  await f.answer(1, [known])
  await pins.waitFor({ state: 'detached' })
  await f.verify(1)
}, 15000)

for (const phone of [false, true]) {
  const mode = phone ? 'phone' : 'desktop'
  check(`Scheduled scope: ${mode} lost destination keeps its filter and retry`, async () => {
    const f = await fixture(phone, [known, sibling])
    await f.p.locator('.scheduled-link').click()
    await f.status.waitFor()
    await f.verify(1)
    f.access(false)
    await f.answer(2, 'denied')
    await f.answer(1, [found])
    expect(await f.retry.count()).toBe(1)
    const scope = f.list.locator('.schedule-scope')
    const go = f.list.locator('.reminder-row.scheduled .reminder-main')
    expect(await scope.innerText()).toContain('a channel you can no longer see')
    expect(await scope.innerText()).not.toContain('#home')
    expect(await go.isDisabled()).toBe(true)
    expect(await go.innerText()).toContain(known.content)
    await f.retry.click()
    await f.answer(3, [found, sibling])
    expect(await go.innerText()).toContain(found.content)
    expect(await go.isDisabled()).toBe(true)
    f.access(true)
    await f.answer(4, [found, sibling])
    expect(await scope.innerText()).toContain('#home')
    expect(await go.isEnabled()).toBe(true)
    expect(await f.list.getByText(sibling.content).count()).toBe(0)
    await f.verify(4)
  }, 15000)
  for (const failure of ['denied', 'offline'] as const) check(`Scheduled read: ${mode} ${failure} never implies empty and retry only reads`, async () => {
    const f = await fixture(phone, failure)
    await f.open()
    expect(await f.empty.count()).toBe(0)
    await expect.poll(() => f.status.innerText()).toMatch(/Loading scheduled/)
    await f.verify(1)
    await f.answer(1, failure)
    await f.retry.waitFor()
    expect(await f.alert.innerText()).toContain("Couldn't load scheduled messages and reminders.")
    expect(await f.empty.count()).toBe(0)
    await f.verify(1)
    await f.retry.click()
    await f.status.waitFor()
    expect(await f.retry.count()).toBe(0)
    await f.answer(2, [found, reminder])
    await f.list.getByText(found.content).waitFor()
    expect(await f.list.getByText(reminder.content).count()).toBe(1)
    expect(await f.alert.count() + await f.empty.count() + await f.status.count()).toBe(0)
    await f.verify(2)
  }, 15000)
  check(`Scheduled read: ${mode} manual check finds an unannounced row`, async () => {
    const f = await fixture(phone)
    await f.open()
    expect(await f.empty.count()).toBe(0)
    await f.verify(1)
    await f.answer(1, [found])
    await f.list.getByText(found.content).waitFor()
    expect(await f.empty.count()).toBe(0)
    await f.verify(1)
  }, 15000)
  check(`Scheduled read: ${mode} scope keeps cached rows, marks failure, confirms empty`, async () => {
    const f = await fixture(phone, [known, sibling, reminder])
    await f.p.locator('.scheduled-link').click()
    await f.list.locator('.schedule-scope').waitFor()
    await f.status.waitFor()
    expect(await f.status.innerText()).toContain('Updating')
    expect(await f.list.getByText(known.content).count()).toBe(1)
    await f.answer(1, 'denied')
    expect(await f.alert.innerText()).toContain('Showing previously loaded items.')
    for (const item of [known, reminder]) expect(await f.list.getByText(item.content).count()).toBe(1)
    expect(await f.list.getByText(sibling.content).count()).toBe(0)
    await f.retry.click()
    await f.answer(2, [sibling])
    await f.empty.waitFor()
    expect(await f.alert.count() + await f.status.count()).toBe(0)
    await f.list.getByText('All scheduled', { exact: true }).click()
    await f.answer(3, [sibling])
    await f.list.getByText(sibling.content).waitFor()
    await f.verify(3)
  }, 15000)
  check(`Scheduled read: ${mode} pending arrivals and removals win`, async () => {
    const f = await fixture(phone, [known, reminder])
    await f.open()
    await f.status.waitFor()
    f.event(found)
    f.event({ ...known, status: 'cancelled' })
    f.event({ ...reminder, content: 'New reminder' })
    await f.list.getByText('New reminder').waitFor()
    await f.answer(1, [known, reminder, sibling])
    await f.list.getByText(sibling.content).waitFor()
    for (const title of [found.content, 'New reminder']) expect(await f.list.getByText(title).count()).toBe(1)
    for (const title of [known.content, reminder.content]) expect(await f.list.getByText(title).count()).toBe(0)
    await f.verify(1)
  }, 15000)
  check(`Scheduled read: ${mode} newest scope wins over late failure`, async () => {
    const f = await fixture(phone, [known])
    await f.p.locator('.scheduled-link').click()
    await f.status.waitFor()
    await f.list.getByText('All scheduled', { exact: true }).click()
    await f.answer(2, [found, sibling])
    await f.answer(1, 'denied')
    expect(await f.list.getByText(found.content).count()).toBe(1)
    expect(await f.alert.count() + await f.status.count()).toBe(0)
    await f.verify(2)
  }, 15000)
  check(`Scheduled read: ${mode} repeated scoped action wins over stale success`, async () => {
    const f = await fixture(phone, [known])
    const link = f.p.locator('.scheduled-link')
    await link.click()
    await f.status.waitFor()
    await f.verify(1)
    await link.evaluate(el => (el as HTMLButtonElement).click())
    await f.answer(2, 'denied')
    await f.answer(1, [found])
    expect(await f.list.getByText(found.content).count()).toBe(0)
    expect(await f.list.getByText(known.content).count()).toBe(1)
    await f.retry.waitFor()
    await f.verify(2)
  }, 15000)
  check(`Scheduled read: ${mode} open during access check waits for authorised snapshot`, async () => {
    const f = await fixture(phone)
    const resume = await f.pauseAccess()
    await f.open()
    await f.status.waitFor()
    expect(await f.empty.count() + await f.retry.count()).toBe(0)
    await f.verify(0)
    resume()
    await f.answer(1, [found])
    await f.list.getByText(found.content).waitFor()
    await f.verify(1)
  }, 15000)
  check(`Scheduled read: ${mode} permission change retires old result before next snapshot`, async () => {
    const f = await fixture(phone)
    await f.open()
    await f.status.waitFor()
    const resume = await f.pauseAccess()
    await f.answer(1, [known])
    expect(await f.list.getByText(known.content).count()).toBe(0)
    await f.verify(1)
    resume()
    await f.answer(2, [])
    await f.empty.waitFor()
    await f.verify(2)
  }, 15000)
}
check('Scheduled read: owner change rejects a late result', async () => {
  const f = await fixture(false, [known])
  await f.p.locator('.scheduled-link').click()
  await f.status.waitFor()
  f.changeViewer()
  // The new viewer gets its snapshot and its own HELLO.
  await f.answer(2, [sibling])
  await f.answer(3, [sibling])
  await f.answer(1, [found])
  expect(await f.list.count()).toBe(0)
  await f.open()
  await f.status.waitFor()
  expect(await f.list.locator('.schedule-scope').count()).toBe(0)
  expect(await f.list.getByText(sibling.content).count()).toBe(1)
  expect(await f.p.getByText(found.content).count()).toBe(0)
  expect(await f.p.getByText(known.content).count()).toBe(0)
  await f.answer(4, [sibling, { ...known, content: 'New viewer message' }])
  expect(await f.list.locator('.reminder-where').allTextContents()).toContain('#replacement')
  expect(await f.list.innerText()).not.toContain('#home')
  await f.verify(4)
}, 15000)
check('Scheduled read: successful cancellation while the read is held is final', async () => {
  const f = await fixture(false, [known, reminder], known.id)
  await f.open()
  await f.status.waitFor()
  const row = f.list.locator('.reminder-row.scheduled')
  await row.getByRole('button', { name: 'Cancel scheduled message' }).click()
  await expect.poll(() => f.writes.length).toBe(1)
  f.deletion.resolve()
  await row.waitFor({ state: 'detached' })
  await f.answer(1, [known, reminder])
  expect(await row.count()).toBe(0)
  expect(await f.list.getByText(reminder.content).count()).toBe(1)
  await f.verify(1, 1)
}, 15000)
for (const item of [known, reminder]) check(`Scheduled read: ${item.kind} acknowledgement after identical read`, async () => {
  const f = await fixture(false, [known, reminder], item.id)
  await f.open()
  await f.status.waitFor()
  const row = f.list.locator('.reminder-row', { hasText: item.content })
  await row.getByRole('button', { name: /Cancel/ }).click()
  await expect.poll(() => f.writes.length).toBe(1)
  await f.answer(1, [known, reminder, found])
  await f.list.getByText(found.content).waitFor()
  f.deletion.resolve()
  await row.waitFor({ state: 'detached' })
  expect(await f.list.getByText(item === known ? reminder.content : known.content).count()).toBe(1)
  await f.verify(1, 1)
}, 15000)
for (const action of ['Cancel', 'Done', 'Later']) for (const change of ['refresh', 'reconnect', 'replaced']) {
  check(`Reminder: ${action} across ${change}`, async () => {
    const item = action === 'Cancel' ? reminder : due
    const f = await fixture(false, [item], item.id, action === 'Later')
    let reads = 0
    if (action === 'Cancel') {
      await f.open()
      await f.answer(++reads, [item])
    } else {
      await f.p.locator('.inbox-button').first().click()
      await f.p.locator('.inbox-panel').getByRole('tab', { name: 'Reminders' }).click()
    }
    const row = f.p.locator('.reminder-row', { hasText: item.content })
    // Under way it also says so: "Done, waiting".
    const button = row.getByRole('button', { name: action === 'Cancel' ? 'Cancel reminder' : new RegExp(`^${action}\\b`), exact: true })
    await button.click()
    if (action === 'Later') await f.p.getByRole('menuitem', { name: /In 20 minutes/ }).click()
    await expect.poll(() => f.writes.length).toBe(1)
    if (change === 'replaced') {
      // A different occurrence can look identical. Returning to the old
      // values cannot restore the original action's authority.
      f.refresh()
      await f.answer(++reads, [{ ...item, created_at: item.created_at - 1 }])
    }
    if (change === 'reconnect') await f.reconnect()
    else f.refresh()
    await f.answer(++reads, [item])
    expect.soft(await button.isDisabled()).toBe(true)
    if (action !== 'Cancel') expect.soft(await row.locator('.reminder-actions button:is(:disabled, [aria-disabled=true])').count()).toBe(2)
    await button.evaluate(el => (el as HTMLButtonElement).click())
    const settled = f.p.waitForResponse(r => r.request().method() !== 'GET')
    f.deletion.resolve()
    await (await settled).finished()
    await f.verify(reads, 1)
    if (change === 'replaced') expect(await button.isEnabled()).toBe(true)
    else if (action === 'Later') {
      expect(await row.locator('time').getAttribute('datetime')).toBe(new Date(f.moves[0]!).toISOString())
      expect(await row.getByRole('button', { name: 'Cancel reminder' }).isEnabled()).toBe(true)
    } else expect(await row.count()).toBe(0)
  }, 15000)
}
for (const variant of ['accepted', 'partial', 'time', 'text', 'run', 'result', 'owner', 'quota', 'stale quota', 'valid']) {
  check(`Reminder receipt: Later ${variant}`, async () => {
    const item = { ...due, user_id: me.id, flags: 0, delivery: null, zone: null, message: null }
    const quota = 'At most 100 pending schedules'
    const f = await fixture(false, [item], item.id, true, at => {
      if (variant.endsWith('quota')) return { status: 429, json: { error: quota } }
      const json = { ...item, status: 'pending', next_at: at }
      if (variant === 'time') json.next_at++
      if (variant === 'text') json.content = 'Different note'
      if (variant === 'run') json.last_run_at++
      if (variant === 'result') json.last_result = 'Changed result'
      if (variant === 'owner') json.user_id = '510003'
      return { status: variant === 'accepted' ? 202 : variant === 'partial' ? 206 : 200, json }
    })
    await f.p.locator('.inbox-button').first().click()
    const inbox = f.p.locator('.inbox-panel')
    await inbox.getByRole('tab', { name: 'Reminders' }).click()
    const row = inbox.locator('.reminder-row')
    await row.getByRole('button', { name: 'Later', exact: true }).click()
    await f.p.getByRole('menuitem', { name: /In 20 minutes/ }).click()
    await expect.poll(() => f.moves.length).toBe(1)
    const stale = variant === 'stale quota'
    if (stale) {
      f.refresh()
      await f.answer(1, [item])
    }
    const settled = f.p.waitForResponse(r => r.request().method() === 'PATCH')
    f.deletion.resolve()
    await (await settled).finished()
    await f.verify(stale ? 1 : 0, 1)
    const valid = variant === 'valid'
    expect(await row.locator('.reminder-text').allTextContents()).toEqual([item.content])
    expect(await row.locator('time').getAttribute('datetime')).toBe(new Date(valid ? f.moves[0]! : item.last_run_at).toISOString())
    expect(await row.locator('.reminder-actions button:enabled').count()).toBe(valid ? 0 : 2)
    const error = row.locator('.reminder-error')
    expect(await error.count()).toBe(valid ? 0 : 1)
    if (variant.endsWith('quota')) expect(await error.innerText()).toBe(`Not moved. ${quota}`)
  }, 15000)
}
for (const variant of ['accepted', 'partial', 'manual refusal', 'automatic refusal']) {
  check(`Reminder receipt: Cancel ${variant}`, async () => {
    const status = variant === 'accepted' ? 202 : variant === 'partial' ? 206 : 503
    const f = await fixture(false, [reminder], reminder.id, false, () => ({
      status, json: status === 503 ? { error: 'Previous refusal' } : { cancelled: reminder.id },
    }))
    await f.open()
    if (variant !== 'manual refusal') await f.answer(1, [reminder])
    const button = f.list.getByRole('button', { name: 'Cancel reminder' })
    await button.click()
    await expect.poll(() => f.writes.length).toBe(1)
    if (variant === 'manual refusal') await f.answer(1, [reminder])
    if (variant === 'automatic refusal') {
      f.refresh()
      await f.answer(2, [reminder])
    }
    const settled = f.p.waitForResponse(r => r.request().method() === 'DELETE')
    f.deletion.resolve()
    await (await settled).finished()
    await f.verify(variant === 'automatic refusal' ? 2 : 1, 1)
    expect(await button.count()).toBe(1)
    expect(await button.isEnabled()).toBe(true)
    const error = f.list.locator('.reminder-error')
    expect(await error.count()).toBe(1)
    if (status === 503) expect(await error.innerText()).toBe('Not cancelled. Previous refusal')
  }, 15000)
}
// The hub's own sentence on a 409 is not shown; the note is the app's, true for every cause.
const hubSays = 'This reminder changed on another device.'
const changedNote = 'This reminder changed before your action. Here is the latest.'
for (const variant of ['done after later', 'later after later', 'later after refire', 'later after dismiss', 'older hub']) {
  check(`Reminder occurrence: ${variant}`, async () => {
    const item = { ...due, user_id: me.id, flags: 0, delivery: null, zone: null, message: null }
    const chosen = now + 7200000
    const refired = variant === 'later after refire'
    const current = refired ? { ...item, last_run_at: now - 1000 } : { ...item, status: 'pending', next_at: chosen }
    const control = variant === 'later after dismiss' || variant === 'older hub'
    const f = await fixture(false, [item], item.id, variant !== 'done after later', at => {
      if (variant === 'later after dismiss') return { status: 404, json: { error: 'Unknown schedule' } }
      if (variant === 'older hub') return { status: 200, json: { ...item, status: 'pending', next_at: at } }
      return { status: 409, json: { error: hubSays, schedule: current } }
    })
    await f.p.locator('.inbox-button').first().click()
    const inbox = f.p.locator('.inbox-panel')
    await inbox.getByRole('tab', { name: 'Reminders' }).click()
    const row = inbox.locator('.reminder-row')
    if (variant === 'done after later') await row.getByRole('button', { name: 'Done', exact: true }).click()
    else {
      await row.getByRole('button', { name: 'Later', exact: true }).click()
      await f.p.getByRole('menuitem', { name: /In 20 minutes/ }).click()
    }
    await expect.poll(() => f.writes.length).toBe(1)
    const settled = f.p.waitForResponse(r => r.request().method() !== 'GET' && r.url().endsWith('/client/schedules/' + item.id))
    f.deletion.resolve()
    await (await settled).finished()
    await f.verify(0, 1)
    const error = row.locator('.reminder-error'), note = row.locator('.reminder-note')
    if (!control) expect((f.bodies[0] as { expect?: unknown }).expect).toEqual({ status: 'done', next_at: null, last_run_at: item.last_run_at })
    if (variant === 'older hub') {
      expect(await row.locator('time').getAttribute('datetime')).toBe(new Date(f.moves[0]!).toISOString())
      expect(await error.count() + await note.count()).toBe(0)
      return
    }
    expect(await row.count()).toBe(1)
    expect(await row.locator('.reminder-text').allTextContents()).toEqual([item.content])
    if (variant === 'later after dismiss') {
      expect(await row.locator('time').getAttribute('datetime')).toBe(new Date(item.last_run_at).toISOString())
      expect(await error.innerText()).toBe('Not moved. It is no longer there.')
      expect(await note.count()).toBe(0)
      return
    }
    expect(await row.getAttribute('class')).toBe(refired ? 'reminder-row due' : 'reminder-row')
    expect(await row.locator('time').getAttribute('datetime')).toBe(new Date(refired ? current.last_run_at : chosen).toISOString())
    expect(await note.innerText()).toBe(changedNote)
    expect(await note.getAttribute('role')).toBe('status')
    expect(await error.count()).toBe(0)
    expect(await row.locator('button:disabled').count()).toBe(0)
  }, 15000)
}
for (const change of ['refresh', 'reconnect', 'removed', 'updated', 'socket'] as const) {
  check(`Scheduled cancellation: acknowledgement after ${change}`, async () => {
    const item = { ...known, user_id: me.id, flags: 0, zone: null, delivery: null, message: null }
    const f = await fixture(false, [item, reminder], item.id)
    await f.open()
    await f.answer(1, [item, reminder])
    const row = f.list.locator('.reminder-row.scheduled', { hasText: item.content })
    const button = row.getByRole('button', { name: 'Cancel scheduled message' })
    await button.click()
    await expect.poll(() => f.writes.length).toBe(1)
    let reads = 1
    if (change === 'removed' || change === 'updated') {
      f.refresh()
      const updated = { ...item, flags: 4096 }
      await f.answer(++reads, change === 'removed' ? [reminder] : [updated, reminder])
      expect(await row.count()).toBe(change === 'removed' ? 0 : 1)
    }
    if (change === 'socket') f.event(item)
    if (change === 'reconnect') await f.reconnect()
    else f.refresh()
    await f.answer(++reads, [item, reminder, found])
    await f.list.getByText(found.content).waitFor()
    expect(await button.isDisabled()).toBe(true)
    const settled = f.p.waitForResponse(r => r.request().method() === 'DELETE')
    f.deletion.resolve()
    await (await settled).finished()
    await f.frames()
    await f.verify(reads, 1)
    expect(await f.list.getByText(reminder.content).count()).toBe(1)
    expect(await f.list.getByText(found.content).count()).toBe(1)
    if (change === 'refresh' || change === 'reconnect') expect(await row.count()).toBe(0)
    else expect(await button.isEnabled()).toBe(true)
  }, 15000)
}
check('Scheduled read: changed occurrence survives an older cancellation', async () => {
  const f = await fixture(false, [known], known.id)
  await f.open()
  await f.status.waitFor()
  await f.list.getByRole('button', { name: 'Cancel scheduled message' }).click()
  await expect.poll(() => f.writes.length).toBe(1)
  await f.answer(1, [{ ...known, next_at: known.next_at + 3600000, content: 'Moved' }])
  const button = f.list.getByRole('button', { name: 'Cancel scheduled message' })
  expect(await button.isDisabled()).toBe(true)
  f.deletion.resolve()
  await expect.poll(() => button.isEnabled()).toBe(true)
  expect(await f.list.getByText('Moved', { exact: true }).count()).toBe(1)
  await f.verify(1, 1)
}, 15000)
check('Scheduled read: tab return while cancelling preserves the outstanding action', async () => {
  const f = await fixture(false, [known], known.id)
  await f.open()
  await f.answer(1, [known])
  const button = f.list.getByRole('button', { name: 'Cancel scheduled message' })
  await button.click()
  await expect.poll(() => f.writes.length).toBe(1)
  await f.panel.getByRole('tab', { name: 'Running' }).click()
  await f.open()
  expect(await button.isDisabled()).toBe(true)
  await f.verify(1, 1)
  f.deletion.resolve()
  await f.empty.waitFor()
  await f.verify(1, 1)
}, 15000)

for (const phone of [false, true]) check(`Scheduled read: ${phone ? 'phone' : 'desktop'} the routines do not move while messages and reminders are read`, async () => {
  const f = await fixture(phone, [], undefined, false, undefined, [{ id: '1', prompt: 'Water the plants', schedule: '0 9 * * *', next_run: new Date(now + 3600000).toISOString(), status: null, channel_id: home.id, thread_id: null }])
  await f.open()
  await f.status.waitFor({ state: 'attached' })
  const row = f.list.locator('.reminder-row.routine')
  const top = async () => (await row.boundingBox())!.y
  await row.waitFor()
  const before = await top()
  expect(await f.empty.count()).toBe(0)
  await f.answer(1, [])
  await expect.poll(() => f.status.count()).toBe(0)
  expect(await top()).toBe(before)
}, 15000)
