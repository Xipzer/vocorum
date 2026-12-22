// A chat opens from the page this device kept of it, and the hub's newest page then takes its
// place. When more than a page came in between and he has read it already (on another device, or
// here just before a reload), his old place is behind him: the chat stands at the newest message,
// as one opened with no kept page does, with no bar to Jump to present.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
let elsewhere: ThreadChannel
let away = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  elsewhere = await f.demo.kimaki.threads.create({ name: 'Somewhere else' })
  away = (await elsewhere.send('Elsewhere.')).id
}, 120_000)
afterAll(async () => { await f?.stop() })

const line = (label: string) => `${label}\nThe second line of ${label}.`
const pane = (p: Page) => p.locator('.app > .chat .chat-history')
const bar = (p: Page) => p.locator('.present-bar, .present-button')
const go = (p: Page, id: string) => p.evaluate((id) => { location.hash = `#/c/${id}` }, id)
const read = async (id: string) => (await f.hub.store.readState(f.owner))[id]
const post = async (th: ThreadChannel, from: number, count: number) => {
  const ids: string[] = []
  for (let i = 0; i < count; i++) ids.push((await th.send(line(`Record ${from + i}`))).id)
  return ids
}
// The newest message the device has kept for this chat.
const keptLast = (p: Page, channel: string) => p.evaluate((channel) => new Promise<string | null>((resolve) => {
  const req = indexedDB.open('vocorum-messages')
  req.onsuccess = () => {
    const db = req.result
    if (!db.objectStoreNames.contains('pages')) { db.close(); return resolve(null) }
    const all = db.transaction('pages').objectStore('pages').getAll()
    all.onsuccess = () => {
      db.close()
      resolve((all.result as Array<{ channelId: string; messages: Array<{ id: string }> }>).find((e) => e.channelId === channel)?.messages.at(-1)?.id ?? null)
    }
  }
}), channel)
const place = (p: Page, id: string) => pane(p).evaluate((el, id) => {
  const row = el.querySelector(`#m-${id}`)?.getBoundingClientRect(), view = el.getBoundingClientRect()
  return { fromEnd: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop), shown: Boolean(row && row.bottom > view.top && row.top < view.bottom), top: row ? Math.round(row.top - view.top) : null }
}, id)

const modes = [
  ['desktop', () => f.page('desktop')],
  ['phone app', () => f.page('phone', {}, { touch: true, ios: true })],
] as const
for (const [mode, open] of modes) for (const kind of ['read elsewhere', 'new to him', 'read just before a reload', 'moved up first'] as const)
test.skipIf(!behaviour)(`${mode}: opened from the page it kept, with more than a page since: ${kind}`, async () => {
  const th = await f.demo.kimaki.threads.create({ name: `Survey ${mode} ${kind}` })
  const had = await post(th, 0, 60)
  const p = await open()
  try {
    await f.go(p, `#/c/${th.id}`)
    await pane(p).locator(`#m-${had.at(-1)}`).waitFor()
    await expect.poll(() => keptLast(p, th.id), { timeout: 10_000 }).toBe(had.at(-1))
    await expect.poll(() => read(th.id), { timeout: 15_000 }).toBe(had.at(-1))
    await go(p, elsewhere.id)
    await pane(p).locator(`#m-${away}`).waitFor()
    if (kind === 'read just before a reload') await p.goto('about:blank')
    const since = await post(th, 60, 120), newest = since.at(-1)!
    if (kind !== 'new to him') await f.hub.store.setRead(f.owner, [[th.id, newest]])
    let release = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    if (kind === 'read just before a reload') {
      // Seen here to its newest, and the app goes away before the device has kept that page.
      await p.addInitScript(() => { IDBObjectStore.prototype.put = function () { throw new DOMException('gone', 'AbortError') } })
    }
    if (kind === 'moved up first') await p.route((u) => u.pathname === `/client/channels/${th.id}/messages`, async (r) => { await held; await r.fallback() })
    await (kind === 'read just before a reload' ? f.go(p, `#/c/${elsewhere.id}`) : p.reload())
    await pane(p).locator(`#m-${away}`).waitFor()
    await go(p, th.id)
    let at = { fromEnd: 0, shown: true, top: null as number | null }
    const own = had.at(-6)!
    if (kind === 'moved up first') {
      await pane(p).locator(`#m-${had.at(-1)}`).waitFor()
      await pane(p).evaluate((el) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -300, bubbles: true })); el.scrollTop -= 300 })
      await p.waitForTimeout(400)
      at = await place(p, own)
      release()
    }
    await pane(p).locator(`#m-${newest}`).waitFor({ state: 'attached' })
    await p.waitForTimeout(1200)
    const now = await place(p, kind === 'moved up first' ? own : kind === 'new to him' ? had.at(-1)! : newest)
    const log = { engine, mode, kind, ...now, was: at.top, bar: await bar(p).count(), read: (await read(th.id)) === newest }
    console.log('OPENS', JSON.stringify(log))
    if (kind === 'moved up first') {
      expect(Math.abs(now.top! - at.top!), 'what he reads stays put').toBeLessThanOrEqual(2)
      return
    }
    if (kind === 'new to him') {
      expect(now.shown, 'where he left off').toBe(true)
      expect(log.read, 'nothing is read for him').toBe(false)
      return
    }
    expect(now, 'at the newest message').toMatchObject({ shown: true })
    expect(now.fromEnd).toBeLessThanOrEqual(3)
    expect(log.bar, 'nothing to jump to').toBe(0)
    // What lies above runs on with no hole as he reads up through it.
    const all = [...had, ...since]
    for (let i = 0; i < 80 && !(await pane(p).locator(`#m-${had.at(-1)}`).count() && !(await p.locator('.history-gap').count())); i++) {
      await pane(p).evaluate((el) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true })); el.scrollTop -= el.clientHeight * 0.8 })
      await p.waitForTimeout(80)
      // He waits at an outline he sees: one he leaves behind stays until he comes near it again.
      await expect.poll(() => pane(p).evaluate((el) => {
        const view = el.getBoundingClientRect()
        return [...el.querySelectorAll('[data-gap]')].some((mark) => { const r = mark.getBoundingClientRect(); return r.bottom > view.top && r.top < view.bottom })
      }), { timeout: 10_000 }).toBe(false)
    }
    const shown = (await pane(p).locator('[id^="m-"]').evaluateAll((rows) => rows.map((r) => r.id.slice(2)))).filter((id) => all.includes(id))
    expect(shown).toEqual(all.slice(all.indexOf(shown[0]!)))
  } finally { await p.context().close() }
}, 120_000)

// The same rule for a view left open on a computer that slept while he read on elsewhere.
for (const kind of ['read elsewhere', 'new to him'] as const)
test.skipIf(!behaviour)(`a chat open at its newest through a sleep, with more than a page since: ${kind}`, async () => {
  const th = await f.demo.kimaki.threads.create({ name: `Woken ${kind}` })
  const had = await post(th, 0, 60)
  const p = await f.page('desktop')
  try {
    const net = await hubGap(f, p)
    await f.go(p, `#/c/${th.id}`)
    await pane(p).locator(`#m-${had.at(-1)}`).waitFor()
    await expect.poll(() => read(th.id), { timeout: 15_000 }).toBe(had.at(-1))
    await net.away()
    const since = await post(th, 60, 120), newest = since.at(-1)!
    if (kind === 'read elsewhere') await f.hub.store.setRead(f.owner, [[th.id, newest]])
    await net.back()
    await pane(p).locator(`#m-${newest}`).waitFor({ state: 'attached', timeout: 20_000 })
    await p.waitForTimeout(1200)
    const end = await place(p, newest), old = await place(p, had.at(-1)!)
    console.log('WOKEN', JSON.stringify({ engine, kind, end, old, bar: await bar(p).count() }))
    if (kind === 'read elsewhere') {
      expect(end.fromEnd).toBeLessThanOrEqual(3)
      expect(await bar(p).count()).toBe(0)
    } else {
      expect(old.shown).toBe(true)
      expect(await read(th.id)).toBe(had.at(-1))
    }
  } finally { await p.context().close() }
}, 120_000)
