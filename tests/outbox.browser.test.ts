// A message sent with no connection is not lost: it shows at once, sending, survives a reload,
// and goes when the hub can be reached, in order, once, even when an answer was lost on its way
// back. A send the hub refuses comes back into the box. Needs `pnpm build:web` and a Playwright
// Chromium (PLAYWRIGHT_CHROMIUM overrides).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LOGIN, pairedDevice, startTestHub, visit, type TestDevice } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'

const built = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache)
  .filter(s => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map(s => path.join(cache, s, 'chrome-linux64/chrome')).find(s => fs.existsSync(s)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(built, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  const { Hub } = await import('../src/hub.ts')
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: built })
  await t.hub.start()
  demo = await startDemoBot(t.hub)
  browser = await chromium.launch({ executablePath })
}, 90_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await t?.cleanup()
})

async function open(name: string) {
  const owner = await pairedDevice(t.hub, name)
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  await visit(page, `${owner.origin}/#/c/${demo.thread.id}`)
  await page.locator('.messages .message').first().waitFor()
  return { ctx, page, owner }
}

// The hub's own messages in the thread with these words, oldest first.
const onHub = async (owner: TestDevice, mark: string) =>
  ((await owner.json<{ messages: Array<{ content: string; nonce?: string }> }>(`/client/channels/${demo.thread.id}/messages?limit=50`)).messages)
    .map((m) => m.content).filter((c) => c.startsWith(mark))
const sending = (page: Page) => page.locator('.messages .message.sending .markdown').allInnerTexts()
// His own rows the hub has, not the demo bot's answers that quote them.
const shown = async (page: Page, mark: string) => (await page.locator('.messages .message:not(.sending) .markdown').allInnerTexts()).filter((t) => t.startsWith(mark))
const write = async (page: Page, text: string) => {
  const box = page.locator('.composer textarea')
  await box.fill(text)
  await box.press('Enter')
}
const sends = (page: Page, onPost: (route: import('playwright-core').Route) => Promise<void>) =>
  page.route('**/client/channels/*/messages', (route) => (route.request().method() === 'POST' ? onPost(route) : route.fallback()))

test.skipIf(!ready)('sent with no connection: shown at once, kept through a reload, and sent in order once the hub is back', async () => {
  const { ctx, page, owner } = await open('outbox-offline')
  try {
    await ctx.setOffline(true)
    await write(page, 'zz-off first')
    await write(page, 'zz-off second')
    await expect.poll(() => sending(page)).toEqual(['zz-off first', 'zz-off second'])
    expect(await page.locator('.composer textarea').inputValue()).toBe('')
    expect(await onHub(owner, 'zz-off')).toEqual([])

    // A reload while the hub still cannot take them: they are there, still sending, in order.
    let refused = 0
    await sends(page, async (route) => { refused++; await route.abort('internetdisconnected') })
    await ctx.setOffline(false)
    await page.reload()
    await page.locator('.messages .message').first().waitFor()
    await expect.poll(() => sending(page)).toEqual(['zz-off first', 'zz-off second'])
    await expect.poll(() => refused).toBeGreaterThan(0)
    expect(await onHub(owner, 'zz-off')).toEqual([])

    // Back: they go, in the order written, once each, and take their rows' places.
    await page.unroute('**/client/channels/*/messages')
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => onHub(owner, 'zz-off'), { timeout: 15_000 }).toEqual(['zz-off first', 'zz-off second'])
    await expect.poll(() => sending(page)).toEqual([])
    expect(await shown(page, 'zz-off')).toEqual(['zz-off first', 'zz-off second'])
    expect(await page.evaluate(() => localStorage.getItem('outbox'))).toBeNull()
    await page.waitForTimeout(1_500)
    expect(await onHub(owner, 'zz-off')).toEqual(['zz-off first', 'zz-off second'])
  } finally { await ctx.close() }
}, 60_000)

// The send arrives but its answer and its live copy are lost, as when the connection drops
// right after it. `older`: the hub is played as one that keeps no nonces (no message-nonce).
async function lose(page: Page, mark: string, older = false) {
  await page.routeWebSocket('**/client/events', (client) => {
    const server = client.connectToServer()
    server.onMessage((raw) => { if (!String(raw).includes(mark)) client.send(raw) })
  })
  if (older) await page.route('**/client/state', async (route) => {
    const response = await route.fetch()
    const state = await response.json()
    await route.fulfill({ response, json: { ...state, features: (state.features ?? []).filter((f: string) => f !== 'message-nonce') } })
  })
  await page.reload()
  await page.locator('.messages .message').first().waitFor()
  const posts: Array<{ nonce?: string; enforce_nonce?: boolean }> = []
  let hold = Promise.resolve()
  await sends(page, async (route) => {
    posts.push(route.request().postDataJSON())
    if (posts.length > 1) { await hold; return route.fallback() }
    await route.fetch()
    await route.abort('connectionreset')
  })
  return { posts, holdNext: (until: Promise<void>) => { hold = until } }
}

test.skipIf(!ready)('an answer lost on its way back: sent again with its nonce, the hub gives back the same message, one in the chat', async () => {
  const { ctx, page, owner } = await open('outbox-lost')
  try {
    const { posts } = await lose(page, 'zz-lost')
    await write(page, 'zz-lost once')
    await expect.poll(() => posts.length, { timeout: 15_000 }).toBe(2)
    await expect.poll(() => sending(page), { timeout: 15_000 }).toEqual([])
    expect(await shown(page, 'zz-lost')).toEqual(['zz-lost once'])
    // The same nonce both times, enforced: the hub made one message.
    expect(posts[0]!.nonce).toBeTruthy()
    expect(posts.map((p) => [p.nonce, p.enforce_nonce])).toEqual([[posts[0]!.nonce, true], [posts[0]!.nonce, true]])
    await page.waitForTimeout(1_500)
    expect([posts.length, await onHub(owner, 'zz-lost')]).toEqual([2, ['zz-lost once']])
    expect(await page.evaluate(() => localStorage.getItem('outbox'))).toBeNull()
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!ready)('a hub that keeps no nonces: after a lost answer the message is found on the hub, not sent again', async () => {
  const { ctx, page, owner } = await open('outbox-lost-older')
  try {
    const { posts } = await lose(page, 'zz-older', true)
    await write(page, 'zz-older once')
    await expect.poll(() => onHub(owner, 'zz-older')).toEqual(['zz-older once'])
    await expect.poll(() => sending(page), { timeout: 15_000 }).toEqual([])
    expect(await shown(page, 'zz-older')).toEqual(['zz-older once'])
    await page.waitForTimeout(1_500)
    expect([posts.length, await onHub(owner, 'zz-older')]).toEqual([1, ['zz-older once']])
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!ready)('sent, its answer lost, and deleted before the retry: the hub says 410, the row goes, nothing is sent again', async () => {
  const { ctx, page, owner } = await open('outbox-gone')
  try {
    let release = () => {}
    const { posts, holdNext } = await lose(page, 'zz-gone')
    holdNext(new Promise<void>((r) => { release = r }))
    await write(page, 'zz-gone soon')
    await expect.poll(() => onHub(owner, 'zz-gone')).toEqual(['zz-gone soon'])
    const id = (await owner.json<{ messages: Array<{ id: string; content: string }> }>(`/client/channels/${demo.thread.id}/messages?limit=50`)).messages.find((m) => m.content === 'zz-gone soon')!.id
    await owner.json(`/client/channels/${demo.thread.id}/messages/${id}`, { method: 'DELETE' })
    const answered = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/messages'))
    release()
    expect((await answered).status()).toBe(410)
    await expect.poll(() => sending(page)).toEqual([])
    expect(await page.evaluate(() => localStorage.getItem('outbox'))).toBeNull()
    expect(await page.locator('.composer textarea').inputValue()).toBe('')
    await page.waitForTimeout(1_500)
    expect([posts.length, await onHub(owner, 'zz-gone')]).toEqual([2, []])
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!ready)('a send the hub refuses comes back into the box with its reason, and is not tried again', async () => {
  const { ctx, page, owner } = await open('outbox-refused')
  try {
    let posts = 0
    await sends(page, async (route) => { posts++; await route.fulfill({ status: 403, json: { error: 'You cannot send messages here' } }) })
    await write(page, 'zz-refused words')
    await expect.poll(() => page.locator('.composer textarea').inputValue()).toBe('zz-refused words')
    await page.getByText('You cannot send messages here').first().waitFor()
    expect(await sending(page)).toEqual([])
    expect(await page.evaluate(() => localStorage.getItem('outbox'))).toBeNull()
    await page.waitForTimeout(1_500)
    expect([posts, await onHub(owner, 'zz-refused')]).toEqual([1, []])
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!ready)('each message has its own nonce, the same words sent twice too, and keeps it through a reload into its send', async () => {
  const { ctx, page, owner } = await open('outbox-nonces')
  try {
    await ctx.setOffline(true)
    await write(page, 'zz-twice same')
    await write(page, 'zz-twice same')
    await expect.poll(() => sending(page)).toEqual(['zz-twice same', 'zz-twice same'])
    const kept = await page.evaluate(() => (JSON.parse(localStorage.getItem('outbox') ?? '[]') as Array<{ nonce: string }>).map((o) => o.nonce))
    expect(kept).toHaveLength(2)
    expect(kept[0]).not.toBe(kept[1])
    // After a reload each goes with the nonce it was given when written. Nothing leaves before
    // the reload: back online, the old page would start the first send, and the reload cut it,
    // so the new page sends it again with the same nonce (the hub keeps one message).
    const posted: string[] = []
    let open = false
    await sends(page, async (route) => {
      if (!open) return route.abort('internetdisconnected')
      posted.push(route.request().postDataJSON().nonce)
      await route.fallback()
    })
    await ctx.setOffline(false)
    await page.reload()
    await page.locator('.messages .message').first().waitFor()
    await expect.poll(() => sending(page)).toEqual(['zz-twice same', 'zz-twice same'])
    open = true
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => onHub(owner, 'zz-twice'), { timeout: 15_000 }).toEqual(['zz-twice same', 'zz-twice same'])
    expect(posted).toEqual(kept)
    await expect.poll(() => sending(page)).toEqual([])
  } finally { await ctx.close() }
}, 60_000)
