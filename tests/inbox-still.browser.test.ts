// The Inbox opens with every row in its place: the agents that wait for him and the mentions come from two
// reads, and whichever is last never comes in above a row that stands, where his finger may already be.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const agents = ['Parcel labels', 'Garden plan']
let sessions: object[] = []
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (let n = 1; n <= 4; n++) await (await f.demo.website.threads.create({ name: `Delivery ${n}` })).send(`<@${f.owner}> Delivery ${n} is here`)
  for (const [n, name] of agents.entries()) {
    const thread = await f.demo.website.threads.create({ name })
    const ask = await thread.send(`Which size for ${name}?`)
    sessions.push({ id: thread.id, title: name, project: 'website', machine: null, state: 'waiting', since: new Date(Date.now() + 1000 * n).toISOString(), lastMessageId: ask.id, ask: { messageId: ask.id, text: `Which size for ${name}?` } })
  }
}, 90_000)
afterAll(async () => { await f?.stop() })

const ROWS = '.inbox-panel .panel-body :is(.notif, .thread-row, .mention-row)'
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
}
