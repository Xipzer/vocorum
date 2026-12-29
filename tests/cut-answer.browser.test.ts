// An answer that breaks off on its way (a phone between two masts, a proxy that lets go) is asked for once more before
// anything says that it did not load. On a real line, cut at a byte, not on an answer made up in the page.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'
import { slowLine, type SlowLine } from './slow-line.ts'

const PHONE = { width: 390, height: 844 }
let f: Fold, home: ThreadChannel, tides: ThreadChannel
beforeAll(async () => {
  if (!ready || !behaviour) return
  f = await startFold()
  home = await f.demo.kimaki.threads.create({ name: 'Harbour' })
  tides = await f.demo.kimaki.threads.create({ name: 'Tides' })
  await home.send('Boats in the harbour')
  for (let i = 0; i < 40; i++) await tides.send(`Tide ${i}. ${'High and low. '.repeat(12)}`)
  await tides.send({ content: 'The table', files: [{ attachment: Buffer.from('High water at noon\n'.repeat(30)), name: 'table.txt' }] })
  await waitFor(() => f.hub.sessions.summaryOf(tides.id)?.machine)
}, 120_000)
afterAll(async () => { await f?.stop() })

async function onLine(line: SlowLine) {
  const origin = `http://localhost:${line.port}`
  f.hub.options.config.publicUrl = origin
  const p = await f.page(PHONE, {}, { touch: true })
  // The kit carries the sign-in of a WebKit window to the hub's own address only. Without its events the app says that it
  // cannot reach the hub, and waits.
  if (engine === 'webkit') await p.routeWebSocket(`ws://localhost:${line.port}/client/events`, (ws) => void ws.connectToServer())
  await p.goto(`${origin}/#/c/${home.id}`)
  await p.locator('.message', { hasText: 'Boats in the harbour' }).waitFor()
  return p
}
const messages = () => new RegExp(`/channels/${tides.id}/messages\\?`)
const open = (p: Page) => p.evaluate((to) => { location.hash = to }, `#/c/${tides.id}`)
// Every error that stood on the page, also one that went away again.
const watch = (p: Page) => p.evaluate(() => {
  const w = window as unknown as { failed: string[] }
  w.failed = []
  new MutationObserver(() => { for (const el of document.querySelectorAll('.not-loaded, [role=alert]')) if (el.textContent) w.failed.push(el.textContent) }).observe(document.body, { childList: true, subtree: true })
})
const failed = (p: Page) => p.evaluate(() => (window as unknown as { failed: string[] }).failed)

test.skipIf(!behaviour).each([0, 90, 700, 2600])('a chat whose messages break off after %i bytes opens without an error', async (at) => {
  const line = await slowLine(f.hub.port, { rate: 250_000, delay: 300 }), p = await onLine(line)
  try {
    await watch(p)
    line.weak()
    const asked = line.breakAt(messages(), at)
    await open(p)
    await p.locator('.message', { hasText: 'Tide 39.' }).waitFor({ timeout: 15_000 })
    expect(asked()).toBeGreaterThanOrEqual(2)
    expect(await failed(p)).toEqual([])
  } finally { await p.context().close(); await line.stop() }
}, 60_000)

test.skipIf(!behaviour)('one that keeps breaking off says so, and Retry brings it', async () => {
  const line = await slowLine(f.hub.port, { rate: 250_000, delay: 100 }), p = await onLine(line)
  try {
    line.breakAt(messages(), 700, 50)
    await open(p)
    await p.locator('.not-loaded').first().waitFor({ timeout: 15_000 })
    line.breakAt(messages(), 0, 0)
    await p.locator('.not-loaded button').first().click()
    await p.locator('.message', { hasText: 'Tide 39.' }).waitFor({ timeout: 15_000 })
  } finally { await p.context().close(); await line.stop() }
}, 60_000)

test.skipIf(!behaviour)("a text file's first lines are there although they broke off once", async () => {
  const line = await slowLine(f.hub.port, { rate: 250_000, delay: 100 }), p = await onLine(line)
  try {
    const asked = line.breakAt(/table\.txt/, 600)
    await open(p)
    await p.getByText('High water at noon').first().waitFor({ timeout: 15_000 })
    expect(asked()).toBe(2)
    expect(await p.getByText('Could not load this file.').count()).toBe(0)
  } finally { await p.context().close(); await line.stop() }
}, 60_000)

test.skipIf(!behaviour)('a chat opened while the line is gone comes by itself as it is back', async () => {
  const line = await slowLine(f.hub.port, { rate: 250_000, delay: 100 }), p = await onLine(line)
  try {
    line.cut()
    await open(p)
    await p.waitForTimeout(5000)
    line.mend()
    await p.locator('.message', { hasText: 'Tide 39.' }).waitFor({ timeout: 30_000 })
    await expect.poll(() => p.locator('.not-loaded').count(), { timeout: 5000 }).toBe(0)
  } finally { await p.context().close(); await line.stop() }
}, 60_000)
