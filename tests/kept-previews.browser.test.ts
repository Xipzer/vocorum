// The small copies of the pictures in the chats this device keeps (kept-previews.ts): with a hub that never answers a chat
// has its pictures, opened again it does not fetch them, and they go with their message, with their chat, when he signs
// out, and before anything else when the device is short of space.
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

type Row = { id: string; width: number; type: string; size: number }
const rows = (p: Page) => p.evaluate(async () => {
  if (!(await indexedDB.databases()).some((d) => d.name === 'vocorum-previews' && d.version)) return []
  return new Promise<Row[]>((done) => {
    const open = indexedDB.open('vocorum-previews')
    // Dropped since it was listed: not made anew here, an empty one that never answers.
    open.onupgradeneeded = () => open.transaction!.abort()
    open.onerror = () => done([])
    open.onsuccess = () => {
      const all = open.result.transaction('rows').objectStore('rows').getAll()
      all.onsuccess = () => { open.result.close(); done(all.result as Row[]) }
    }
  })
})
const startKept = (p: Page) => p.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === 'vocorum-start' && d.version) && new Promise<boolean>((done) => {
  const open = indexedDB.open('vocorum-start')
  open.onsuccess = () => {
    const db = open.result
    if (!db.objectStoreNames.contains('start')) { db.close(); return done(false) }
    const last = db.transaction('start').objectStore('start').get('last')
    last.onsuccess = () => { db.close(); done(!!last.result) }
  }
}))
const drawn = (p: Page) => p.locator('.app > .chat .media-open img').evaluateAll((all) => (all as HTMLImageElement[]).map((img) => img.complete && img.naturalWidth > 0))
/** Whether the browser has each picture under its address, so that one more <img> of it is whole at once. */
const atHand = (p: Page) => p.locator('.app > .chat .media-open img').evaluateAll((all) => (all as HTMLImageElement[]).map(({ currentSrc }) => { const img = new Image(); img.src = currentSrc; return img.complete && img.naturalWidth > 0 }))
const shot = (width: number, hue: number) => sharp({ create: { width, height: Math.round(width * 0.6), channels: 3, background: `hsl(${hue},70%,50%)` } }).png().toBuffer()
let n = 0
/** A thread with a large picture and one small enough to be shown itself. */
async function thread() {
  const th = await f.demo.kimaki.threads.create({ name: `Pictures ${++n}` }) as ThreadChannel
  await th.send('Two of them.')
  const large = await th.send({ content: 'Large', files: [{ name: 'large.png', attachment: await shot(2400, 20) }] })
  const small = await th.send({ content: 'Small', files: [{ name: 'small.png', attachment: await shot(300, 200) }] })
  return { th, large, small, ids: [large, small].map((m) => m.attachments.first()!.id) }
}
const kept = async (p: Page, ids: string[]) => { await expect.poll(async () => (await rows(p)).map((r) => r.id).sort(), { timeout: 20_000 }).toEqual([...ids].sort()) }

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`${size}: with a hub that never answers a chat has its pictures; opened again it does not fetch the hub's copies`, async () => {
  const { th, ids } = await thread()
  const p = await f.page(size, {}, size === 'phone' ? { ios: true, scale: 3 } : {})
  try {
    let away = false
    await p.routeWebSocket('**/client/events', (client) => { if (!away) client.connectToServer() })
    await f.go(p, `#/c/${th.id}`)
    await expect.poll(() => drawn(p)).toEqual([true, true])
    await kept(p, ids)
    // The hub's own small copies, never the file he sent.
    for (const row of await rows(p)) expect(row).toMatchObject({ type: 'image/webp' })
    // What opens from the chat (the viewer, the editor) stands there at once, as before they were fetched.
    expect(await atHand(p)).toEqual([true, true])
    await expect.poll(() => startKept(p), { timeout: 15_000 }).toBe(true)

    const asked: string[] = []
    p.on('request', (r) => { if (r.url().includes('/attachments/')) asked.push(r.url()) })
    await p.reload()
    await expect.poll(() => drawn(p)).toEqual([true, true])
    await p.waitForTimeout(2500)
    // The small one is its own file, which is better than a copy while the hub is there.
    expect(asked.filter((url) => !url.includes('small.png'))).toEqual([])

    away = true
    await p.route(/\/(client|attachments)\//, () => {})
    await p.reload()
    await expect.poll(() => drawn(p), { timeout: 15_000 }).toEqual([true, true])
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a picture he copies and draws on is fetched for that alone: what opens from the chat next still stands there at once', async () => {
  const { th, small } = await thread(), p = await f.page('desktop'), asked: string[] = []
  try {
    await p.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { write: async ([item]: ClipboardItem[]) => { document.body.dataset['copied'] = (await item!.getType('image/png')).type } } }))
    await p.route('**/small.png*', (r) => { asked.push(r.request().resourceType()); return r.continue() })
    await f.go(p, `#/c/${th.id}`)
    await expect.poll(() => drawn(p)).toEqual([true, true])
    const press = async (name: string) => { await p.locator(`#m-${small.id} .media-open img`).click({ button: 'right' }); await p.getByRole('menuitem', { name }).click() }
    asked.length = 0
    await press('Copy Image')
    await expect.poll(() => p.evaluate(() => document.body.dataset['copied'])).toBe('image/png')
    expect(await atHand(p)).toEqual([true, true])
    await press('Draw and Send Back')
    const editor = p.getByRole('dialog', { name: 'Edit image' })
    await editor.locator('canvas').waitFor()
    // The file itself has taken the place of what the chat shows.
    await expect.poll(() => editor.locator('.image-editor-picture > img').count()).toBe(0)
    expect(await atHand(p)).toEqual([true, true])
    expect(asked).toEqual(['fetch', 'fetch'])
  } finally { await p.context().close() }
}, 60_000)

const change = (p: Page, database: string, store: string, how: 'spoil' | 'clear') => p.evaluate(([database, store, how]) => new Promise<void>((done) => {
  const open = indexedDB.open(database!)
  open.onsuccess = () => {
    const tx = open.result.transaction(store!, 'readwrite'), all = tx.objectStore(store!)
    if (how === 'clear') all.clear()
    else { const keys = all.getAllKeys(); keys.onsuccess = () => { for (const key of keys.result) all.put(new Uint8Array(500).buffer, key) } }
    tx.oncomplete = () => { open.result.close(); done() }
  }
}), [database, store, how])
const addresses = (p: Page) => p.locator('.app > .chat .media-open img').evaluateAll((all) => (all as HTMLImageElement[]).map((img) => img.currentSrc))

test.skipIf(!behaviour)('a copy that stood in gives way to the hub\'s own once the hub is back', async () => {
  const { th, ids } = await thread()
  const p = await f.page('desktop')
  try {
    let away = false
    await p.routeWebSocket('**/client/events', (client) => { if (!away) client.connectToServer(); else void client.close() })
    await f.go(p, `#/c/${th.id}`)
    await kept(p, ids)
    await expect.poll(() => startKept(p), { timeout: 15_000 }).toBe(true)
    away = true
    await p.route(/\/(client|attachments)\//, (r) => away ? r.abort() : r.fallback())
    await p.reload()
    await expect.poll(async () => (await addresses(p)).map((url) => url.startsWith('blob:')), { timeout: 15_000 }).toEqual([true, true])
    away = false
    await p.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(async () => (await addresses(p))[1], { timeout: 30_000 }).toMatch(/^http.*small\.png/)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a copy that will not draw gives way to the hub\'s own', async () => {
  const { th, ids } = await thread()
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${th.id}`)
    await kept(p, ids)
    await change(p, 'vocorum-previews', 'bytes', 'spoil')
    await p.reload()
    await expect.poll(() => drawn(p), { timeout: 15_000 }).toEqual([true, true])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a copy whose message went as the app was closed goes at its next start', async () => {
  const { th, ids } = await thread()
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${th.id}`)
    await kept(p, ids)
    await f.go(p, '#/settings')
    await p.waitForTimeout(2_500)
    await change(p, 'vocorum-messages', 'pages', 'clear')
    await p.reload()
    await kept(p, [])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a copy goes with its message, and with its chat', async () => {
  const { th, large, ids } = await thread()
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${th.id}`)
    await kept(p, ids)
    await large.delete()
    await kept(p, [ids[1]!])
    await f.go(p, `#/c/${f.demo.website.id}`)
    await th.delete()
    await kept(p, [])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('none is left when the hub has signed the device out', async () => {
  const { th, ids } = await thread()
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${th.id}`)
    await kept(p, ids)
    await p.route('**/client/auth/status', (r) => r.fulfill({ json: { signedIn: false } }))
    await p.route('**/client/state*', (r) => r.fulfill({ status: 401, json: { error: 'Sign in' } }))
    await p.reload()
    await kept(p, [])
  } finally { await p.context().close() }
}, 60_000)

// His messages would not fit, so the pictures give way, and the next write goes in.
test.skipIf(!behaviour)('short of space the pictures go first, and what he has of his chats is kept', async () => {
  const { th, ids } = await thread()
  const p = await f.page('desktop')
  try {
    // A write ends as one the device has no space for, for as long as `full` says so.
    await p.addInitScript(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
        const made = put.apply(this, args)
        if (this.name === 'pages' && 'full' in window) {
          Object.defineProperty(this.transaction, 'error', { value: new DOMException('No space', 'QuotaExceededError') })
          this.transaction.abort()
        }
        return made
      }
    })
    await f.go(p, `#/c/${th.id}`)
    await kept(p, ids)
    await p.evaluate(() => { (window as unknown as { full?: boolean }).full = true })
    // Written from another device of his: an agent's words are not kept at once.
    const say = async (content: string) => (await pairedDevice(f.hub, 'other')).json(`/client/channels/${th.id}/messages`, { method: 'POST', json: { content } })
    await say('One more, that has no room.')
    await kept(p, [])
    await p.evaluate(() => { delete (window as unknown as { full?: boolean }).full })
    await say('And one that has.')
    await expect.poll(() => p.evaluate(() => new Promise<string>((done) => {
      const open = indexedDB.open('vocorum-messages')
      open.onsuccess = () => { const all = open.result.transaction('pages').objectStore('pages').getAll(); all.onsuccess = () => { open.result.close(); done(JSON.stringify(all.result)) } }
    })), { timeout: 10_000 }).toContain('And one that has.')
  } finally { await p.context().close() }
}, 60_000)
