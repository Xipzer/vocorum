// An open menu is his: a connection that drops and comes back, with the check of his rights that follows, leaves
// it under his finger and what it offers still works. It closes once his rights are another (Xipz's rows: a menu of
// a queued message closed by itself just after the app came back).
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState, waitFor } from './helpers.ts'
import { holdRow } from './hold-in-view.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold, seq = 0
const fromBot = (route: string, method: string, body: unknown) =>
  fetch(`${f.hub.localUrl}${route}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })

const menu = (p: Page) => p.locator('.sheet[role=menu]')
/** Away and back, until what follows a connection was read. */
async function gap(p: Page, hub: Awaited<ReturnType<typeof hubGap>>) {
  await hub.away()
  await p.locator('.offline-notice').waitFor()
  const read = p.waitForResponse((r) => new URL(r.url()).pathname === '/client/state')
  await hub.back()
  await read
  await p.locator('.offline-notice').waitFor({ state: 'detached' })
  await p.waitForTimeout(400)
}
async function queued(name: string) {
  const thread = await f.demo.kimaki.threads.create({ name })
  await thread.send('Under way.')
  expect((await fromBot('/hub/hello', 'POST', { features: ['delivery'] })).status).toBe(200)
  await waitFor(() => f.hub.sessions.summaryOf(thread.id)?.sendChoice === true)
  const items = ['Then the north light', 'Then the south light'].map((text, i) => ({ id: `q-${i}`, from: { kind: 'agent', name: 'Relay' }, text, queuedAt: Date.now() - 60_000 }))
  expect((await fromBot(`/hub/queues/${thread.id}`, 'PUT', { seq: ++seq, items, left: [], sleep: null })).status).toBe(200)
  return thread
}
const openQueued = async (p: Page, id: string) => {
  await f.go(p, `#/c/${id}`)
  await p.locator('.send-strip .strip-count').tap()
  const row = p.locator('.wait-panel[data-open] .queue-row').nth(1)
  await row.waitFor()
  await holdRow(row.locator('.hold-row'))
  await menu(p).getByRole('menuitem', { name: 'Delete' }).waitFor()
}

test.skipIf(!behaviour)('phone: the menu of a queued message outlasts a lost connection, and its Delete still asks', async () => {
  const thread = await queued('Two lights')
  const p = await f.page('phone')
  try {
    const hub = await hubGap(f, p)
    await openQueued(p, thread.id)
    await gap(p, hub)
    await menu(p).getByRole('menuitem', { name: 'Delete' }).tap()
    await p.getByText('Delete from queue?').waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: that menu closes once his rights there are others', async () => {
  const thread = await queued('Two lamps')
  const p = await f.page('phone')
  try {
    const hub = await hubGap(f, p)
    let less = false
    await rewriteState(p, (state) => (less ? { ...state, threads: state.threads.map((t: { id: string; permissions: string }) => (t.id === thread.id ? { ...t, permissions: String(BigInt(t.permissions) & ~(1n << 13n)) } : t)) } : state))
    await openQueued(p, thread.id)
    less = true
    await hub.away()
    await hub.back()
    await menu(p).waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: a server\u2019s menu, a chat\u2019s Move to and the filter of the threads outlast it, and do what they say', async () => {
  const p = await f.page('desktop')
  try {
    const hub = await hubGap(f, p)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.side-title').click()
    const hide = p.getByRole('menuitemcheckbox', { name: 'Hide Muted Channels' })
    await hide.waitFor()
    await gap(p, hub)
    const wrote = p.waitForRequest((r) => r.method() !== 'GET' && /\/client\/guilds\/\d+\/settings$/.test(r.url()))
    await hide.click()
    await wrote
    await p.keyboard.press('Escape')
    await menu(p).waitFor({ state: 'detached' })
    const filter = p.locator('.sidebar .mark-trigger').first()
    await filter.click()
    await menu(p).waitFor()
    await gap(p, hub)
    expect(await menu(p).count()).toBe(1)
    await p.keyboard.press('Escape')
    await menu(p).waitFor({ state: 'detached' })
    const row = p.locator('.sidebar .channel.active').first()
    await row.click({ button: 'right' })
    const pin = p.getByRole('menuitem', { name: 'Pin Channel to Top' })
    await pin.waitFor()
    await gap(p, hub)
    const pinned = p.waitForRequest((r) => r.method() !== 'GET' && r.url().includes('favourite'))
    await pin.click()
    await pinned
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('computer: the times to be reminded of a bookmark outlast it, and set the reminder', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Fog signal' })
  const post = await thread.send('The horn is tested at noon')
  const p = await f.page('desktop')
  try {
    const hub = await hubGap(f, p)
    await f.go(p, `#/c/${thread.id}`)
    await p.evaluate(({ c, m }) => fetch(`/client/bookmarks/${c}/${m}`, { method: 'PUT' }).then((r) => r.status), { c: thread.id, m: post.id })
    await p.locator('.inbox-button:visible').first().click()
    await p.getByRole('tab', { name: 'Bookmarks' }).or(p.getByRole('button', { name: 'Bookmarks' })).first().click()
    await p.getByRole('button', { name: /remind/i }).first().click()
    const time = menu(p).getByRole('menuitem').first()
    await time.waitFor()
    await gap(p, hub)
    const set = p.waitForRequest((r) => r.method() === 'POST' && /schedule|remind/.test(r.url()))
    await time.click()
    await set
  } finally { await p.context().close() }
}, 60_000)
