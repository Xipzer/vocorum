// The Inbox opens with every row in its place: the agents that wait for him and the mentions come from two
// reads, and whichever is last never comes in above a row that stands, where his finger may already be.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const agents = ['Parcel labels', 'Garden plan']
let sessions: object[] = []
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (let n = 1; n <= 12; n++) await (await f.demo.website.threads.create({ name: `Delivery ${n}` })).send(`<@${f.owner}> Delivery ${n} is here`)
  for (const [n, name] of agents.entries()) {
    const thread = await f.demo.website.threads.create({ name })
    const ask = await thread.send(`Which size for ${name}?`)
    sessions.push({ id: thread.id, title: name, project: 'website', machine: null, state: 'waiting', since: new Date(Date.now() + 1000 * n).toISOString(), lastMessageId: ask.id, ask: { messageId: ask.id, text: `Which size for ${name}?` } })
  }
}, 90_000)
afterAll(async () => { await f?.stop() })

const ROWS = '.inbox-panel .panel-body :is(.notif, .thread-row, .mention-row):not(.outlines *)'
const still = (p: Page) => p.evaluate(rows => {
  const first = new Map<string, number>(), moved: string[] = []
  Object.assign(window, { moved })
  const look = () => {
    for (const row of document.querySelectorAll<HTMLElement>(rows)) {
      const said = row.textContent!.replace(/\s+/g, ' '), body = row.closest<HTMLElement>('.panel-body')!
      const at = Math.round(row.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop)
      if (!row.getClientRects().length) continue
      const was = first.get(said)
      if (was === undefined) first.set(said, at)
      else if (Math.abs(at - was) > 1) { moved.push(`${said}: ${was} to ${at}`); first.set(said, at) }
    }
    requestAnimationFrame(look)
  }
  look()
}, ROWS)
const moved = (p: Page) => p.evaluate(() => (window as never as { moved: string[] }).moved)

async function opened(size: 'phone' | 'desktop', late: 'overview' | 'inbox' | null, answer?: () => boolean) {
  const p = await f.page(size)
  const gate = Promise.withResolvers<void>()
  await p.route('**/client/overview*', async r => {
    if (late === 'overview') await gate.promise
    if (answer && !answer()) return r.fulfill({ status: 500, json: { error: 'Fixture' } })
    await r.fulfill({ json: { machines: [], sessions } })
  })
  await p.route('**/client/inbox', async r => { const got = await r.fetch(); if (late === 'inbox') await gate.promise; await r.fulfill({ response: got }) })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
  await still(p)
  const open = async () => {
    await p.locator('.inbox-button').first().click()
    await p.locator('.inbox-panel').waitFor()
    if (size === 'desktop') await p.getByRole('tab', { name: 'For you' }).click()
  }
  await open()
  return { p, gate, open }
}

for (const size of ['phone', 'desktop'] as const) {
  for (const late of ['overview', 'inbox'] as const) test.skipIf(!ready)(`${size}: ${late} answers last, and no row that stands moves`, async () => {
    const { p, gate } = await opened(size, late)
    try {
      const panel = p.locator('.inbox-panel')
      await panel.getByRole('status', { name: 'Loading inbox' }).waitFor()
      // A computer lists the agents above the mentions: they need not wait for what comes under them.
      if (size === 'phone' || late === 'overview') expect(await p.locator(ROWS).count()).toBe(0)
      else await panel.getByText('Which size for Parcel labels?').waitFor()
      gate.resolve()
      await panel.getByText('Delivery 4 is here').first().waitFor()
      await panel.getByText('Which size for Garden plan?').first().waitFor()
      await p.waitForTimeout(300)
      expect(await moved(p)).toEqual([])
      expect(await panel.getByRole('status', { name: 'Loading inbox' }).count()).toBe(0)
    } finally { gate.resolve(); await p.context().close() }
  }, 40_000)

  test.skipIf(!ready)(`${size}: agents that could not be read are said, with Retry, and the mentions stand`, async () => {
    let up = false
    const { p } = await opened(size, null, () => up)
    try {
      const panel = p.locator('.inbox-panel')
      await panel.getByText("Couldn't load the agents that wait for you.").waitFor()
      await panel.getByText('Delivery 4 is here').first().waitFor()
      up = true
      await panel.getByRole('button', { name: 'Retry' }).click()
      await panel.getByText('Which size for Garden plan?').first().waitFor()
      expect(await panel.getByText("Couldn't load").count()).toBe(0)
    } finally { await p.context().close() }
  }, 40_000)

  test.skipIf(!ready)(`${size}: beside what could be read, agents and mentions that could not are one line, not two`, async () => {
    let up = false
    const p = await f.page(size)
    const refused = { status: 500, json: { error: 'Fixture' } }
    try {
      await p.route(/\/client\/(overview|inbox)(\?|$)/, (r) => (up ? r.continue() : r.fulfill(refused)))
      await p.route('**/client/schedules', (r) => r.fulfill({ json: { schedules: [{ id: '703', kind: 'reminder', channel_id: f.demo.website.id, message_id: null, cron: null, content: 'Look at the timetable', next_at: null, last_run_at: Date.now() - 60_000, created_at: Date.now() - 600_000, status: 'done' }] } }))
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.inbox-button').first().click()
      const panel = p.locator('.inbox-panel')
      if (size === 'desktop') await panel.getByRole('tab', { name: 'For you' }).click()
      await panel.getByText('Look at the timetable').first().waitFor()
      await panel.getByText(/^Couldn't load/).first().waitFor()
      await p.waitForTimeout(1000)
      expect(await panel.getByText(/^Couldn't load/).allInnerTexts()).toEqual(["Couldn't load all of your Inbox."])
      up = true
      await panel.getByRole('button', { name: 'Retry' }).click()
      await expect.poll(() => panel.getByText(/^Couldn't load/).count()).toBe(0)
    } finally { await p.context().close() }
  }, 40_000)

  test.skipIf(!ready)(`${size}: opened again after a new mention, the list stands with it from its first row`, async () => {
    const { p, open } = await opened(size, null)
    try {
      const panel = p.locator('.inbox-panel')
      await panel.getByText('Delivery 4 is here').first().waitFor()
      await panel.getByText('Which size for Garden plan?').first().waitFor()
      if (size === 'phone') await p.goBack()
      else await p.keyboard.press('Escape')
      await panel.waitFor({ state: 'detached' })
      const name = `Late ${size}`
      await (await f.demo.website.threads.create({ name })).send(`<@${f.owner}> ${name} is here`)
      await p.locator('.sidebar').getByText(name).first().waitFor({ state: 'attached' })
      await p.waitForTimeout(300)
      await still(p)
      await open()
      await panel.getByText(`${name} is here`).first().waitFor()
      await p.waitForTimeout(300)
      expect(await moved(p)).toEqual([])
    } finally { await p.context().close() }
  }, 40_000)

  const mention = async (name: string) => { await (await f.demo.website.threads.create({ name })).send(`<@${f.owner}> ${name} is here`) }
  const at = (p: Page, text: string) => p.locator(ROWS).filter({ hasText: text }).first().evaluate(row => Math.round(row.getBoundingClientRect().top))

  test.skipIf(!ready)(`${size}: scrolled down, the row he looks at stays where it is when a new one comes in at the top`, async () => {
    const { p } = await opened(size, null)
    try {
      const panel = p.locator('.inbox-panel')
      await panel.getByText('Delivery 6 is here').first().waitFor()
      await panel.locator('.panel-body').evaluate(body => { body.scrollTop = 420 })
      await p.waitForTimeout(100)
      const was = await at(p, 'Delivery 6 is here')
      await mention(`Scrolled ${size}`)
      await panel.getByText(`Scrolled ${size} is here`).first().waitFor({ state: 'attached' })
      await p.waitForTimeout(100)
      expect(Math.abs(await at(p, 'Delivery 6 is here') - was)).toBeLessThanOrEqual(1)
    } finally { await p.context().close() }
  }, 40_000)

  test.skipIf(!ready || (size === 'phone' && engine === 'webkit'))(`${size}: while he presses nothing moves under it, and what came is there once he lets go`, async () => {
    await mention(`Top ${size}`)
    const { p } = await opened(size, null)
    try {
      const panel = p.locator('.inbox-panel'), row = p.locator(ROWS).filter({ hasText: `Top ${size} is here` }).first()
      await row.waitFor()
      await p.waitForTimeout(400)
      const box = (await row.boundingBox())!, x = box.x + 80, y = box.y + box.height / 2
      const touch = size === 'phone' ? await p.context().newCDPSession(p) : null
      if (touch) await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      else { await p.mouse.move(x, y); await p.mouse.down() }
      const read = p.waitForResponse('**/client/inbox')
      const was = await at(p, `Top ${size} is here`)
      await mention(`Pressed ${size}`)
      await (await read).finished()
      await p.waitForTimeout(250)
      expect(await panel.getByText(`Pressed ${size} is here`).count()).toBe(0)
      expect(await at(p, `Top ${size} is here`)).toBe(was)
      // Let go somewhere else: it presses nothing, and the list goes on.
      if (touch) await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
      else { await p.mouse.move(x, y + 400); await p.mouse.up() }
      await panel.getByText(`Pressed ${size} is here`).first().waitFor()
    } finally { await p.context().close() }
  }, 40_000)
}

test.skipIf(!ready)('a press lets go on the row it went down on, though a new one came meanwhile', async () => {
  const { p } = await opened('desktop', null)
  try {
    const agent = p.locator('.inbox-panel .thread-row').filter({ hasText: 'Garden plan' })
    await agent.waitFor()
    await agent.hover()
    await p.mouse.down()
    sessions = [{ ...sessions[0], id: f.demo.kimaki.id, title: 'Newest of all', since: new Date(Date.now() + 60_000).toISOString() }, ...sessions]
    f.hub.events.send('RESYNC', {})
    await p.waitForTimeout(1200)
    await p.mouse.up()
    await p.waitForFunction(id => location.hash.includes(id), (sessions[2] as { id: string }).id)
  } finally { sessions = sessions.slice(1); await p.context().close() }
}, 40_000)
