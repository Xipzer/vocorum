// A page opened on what the device kept, for kept-start and kept-start-whose.
import { afterAll, beforeAll, expect } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

export let f: Fold
export const shots = process.env['HUB_SCREENSHOTS']
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

export const HUB = '**/client/**'
export type Kept = { owner: string; at: number; write: string }
/** The head of what the device kept; `put`: kept in its place first. */
export const start = (p: Page, put?: Kept) => p.evaluate(async (put) => {
  if (!(await indexedDB.databases()).some((d) => d.name === 'vocorum-start')) return null
  return new Promise<Kept | null>((done) => {
    const open = indexedDB.open('vocorum-start')
    open.onerror = () => done(null)
    open.onsuccess = () => {
      const db = open.result
      if (!db.objectStoreNames.contains('start')) { db.close(); return done(null) }
      const store = db.transaction('start', put ? 'readwrite' : 'readonly').objectStore('start')
      if (put) store.put(put, 'last')
      const row = store.get('last')
      row.onsuccess = () => { db.close(); done(row.result ?? null) }
    }
  })
}, put)
/** What lies beside it: when that was, the names of threads that are new or other ones, and the ids of those that went. */
export const since = (p: Page) => p.evaluate(() => new Promise<{ write: string; at: number; names: string[]; gone: string[] } | null>((done) => {
  const open = indexedDB.open('vocorum-start')
  open.onsuccess = () => {
    const row = open.result.transaction('start').objectStore('start').get('since')
    row.onsuccess = () => { open.result.close(); done(row.result ? { write: row.result.write, at: row.result.at, names: row.result.rows.threads.map((t: { name: string }) => t.name), gone: row.result.gone.threads } : null) }
  }
}))
/** Whether every piece the head names is there. */
export const whole = (p: Page) => p.evaluate(() => new Promise<boolean>((done) => {
  const open = indexedDB.open('vocorum-start')
  open.onsuccess = () => {
    const store = open.result.transaction('start').objectStore('start')
    store.get('last').onsuccess = (e) => {
      const head = (e.target as IDBRequest).result as { write: string; pieces: number }
      store.count(IDBKeyRange.bound([head.write], [head.write, []])).onsuccess = (n) => { open.result.close(); done((n.target as IDBRequest).result === head.pieces) }
    }
  }
}))
/** Whether the chat's own page is kept (message-cache.ts). */
export const pageKept = (p: Page) => p.evaluate(async (id) => {
  if (!(await indexedDB.databases()).some((d) => d.name === 'vocorum-messages')) return false
  return new Promise<boolean>((done) => {
    const open = indexedDB.open('vocorum-messages')
    open.onerror = () => done(false)
    open.onsuccess = () => {
      const db = open.result
      if (!db.objectStoreNames.contains('pages')) { db.close(); return done(false) }
      const keys = db.transaction('pages').objectStore('pages').getAllKeys()
      keys.onsuccess = () => { db.close(); done(keys.result.some((k) => String(k).endsWith(`:${id}`))) }
    }
  })
}, f.demo.thread.id)
/** Put away, over a minute after it was last kept: more often it is not. */
export const putAway = (p: Page) => p.evaluate(() => {
  const now = performance.now.bind(performance)
  performance.now = () => now() + 120_000
  window.dispatchEvent(new Event('pagehide'))
})
export const note = (p: Page) => p.locator('.offline-notice')
export const card = (p: Page) => p.getByRole('heading', { name: "Can't reach the hub" })
export const chat = (p: Page) => p.getByText('The reducer skipped turns with')
/** Written from another device of his. */
export const say = (content: string, channel = f.demo.thread.id) => pairedDevice(f.hub, 'other').then((d) => d.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content } })) as Promise<{ id: string }>

/** A page that was open on the thread with the hub there, and then lost it. `itself`: it keeps what it has when it does so by
 *  itself, some seconds on; without, it is asked to at once, as when it is put away. */
export async function kept(size: 'desktop' | 'phone' = 'desktop', itself = false) {
  const p = await f.page(size)
  let away = false
  const lines = new Set<{ close: () => unknown }>()
  await p.routeWebSocket('**/client/events', (client) => { if (away) return void client.close(); client.connectToServer(); lines.add(client) })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await chat(p).waitFor()
  if (!itself) await p.evaluate(() => void window.dispatchEvent(new Event('pagehide')))
  await expect.poll(async () => Boolean(await start(p)) && await pageKept(p), { timeout: 12_000 }).toBe(true)
  /** The hub ends the line and answers everything with this from then on. */
  const refuse = async (status: number, json: object) => {
    away = true
    // The sign-in check itself may be answered: then the rest is refused.
    await p.route(HUB, (r) => r.fulfill(status === 200 && !r.request().url().endsWith('/client/auth/status') ? { status: 401, json: { error: 'Sign in' } } : { status, json }))
    for (const line of lines) await line.close()
  }
  // The line ends too: a word of the hub that comes over it is a word he was told.
  return { p, refuse, lose: async () => { away = true; await p.route(HUB, (r) => r.abort()); for (const line of lines) await line.close() }, back: async () => { away = false; await p.unroute(HUB) } }
}
