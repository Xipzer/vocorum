// A message sent with no connection is not lost: it shows at once, sending, survives a reload,
// and goes when the hub can be reached, in order, once, even when an answer was lost on its way
// back. A send the hub refuses stays in the chat, failed, with Retry and Delete. Needs `pnpm build:web` and a Playwright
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

test.skipIf(!ready)('a send the hub refuses stays, failed, with its reason: not tried again by itself, kept through a reload; Retry sends it once, Delete takes it away', async () => {
  const { ctx, page, owner } = await open('outbox-refused')
  try {
    let posts = 0, refuse = true
    // A fault on the hub: it may pass later, so Retry is offered.
    await sends(page, async (route) => { posts++; if (refuse) await route.fulfill({ status: 500, json: { error: 'The hub could not take it' } }); else await route.fallback() })
    const failed = page.locator('.messages .message.unsent')
    await write(page, 'zz-refused words')
    await failed.locator('.send-failed', { hasText: 'Message failed to send · The hub could not take it' }).waitFor()
    expect(await failed.locator('.markdown').innerText()).toBe('zz-refused words')
    expect(await page.locator('.composer textarea').inputValue()).toBe('')
    await page.waitForTimeout(1_500)
    expect([posts, await onHub(owner, 'zz-refused')]).toEqual([1, []])
    // A reload finds it failed, and still does not send it.
    await page.reload()
    await failed.locator('.send-failed').waitFor()
    await page.waitForTimeout(1_000)
    expect(posts).toBe(1)
    // Retry: it goes, once.
    refuse = false
    await failed.getByRole('button', { name: 'Retry' }).click()
    await expect.poll(() => onHub(owner, 'zz-refused')).toEqual(['zz-refused words'])
    await expect.poll(() => failed.count()).toBe(0)
    expect(await page.evaluate(() => localStorage.getItem('outbox'))).toBeNull()
    // Delete: refused again, then taken away, from the chat and the list.
    refuse = true
    await write(page, 'zz-refused twice')
    await failed.waitFor()
    await failed.getByRole('button', { name: 'Delete' }).click()
    await expect.poll(() => failed.count()).toBe(0)
    expect(await page.evaluate(() => localStorage.getItem('outbox'))).toBeNull()
    expect(await onHub(owner, 'zz-refused twice')).toEqual([])
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!ready)('a refusal that stands (no permission) offers no Retry and says so, through a reload too; its line is one line at any width, the reason cut short before the actions', async () => {
  const { ctx, page } = await open('outbox-stands')
  try {
    const reason = 'You cannot send messages here because this channel is read-only for members without the Writer role, and that will not change by trying again'
    await sends(page, async (route) => route.fulfill({ status: 403, json: { error: reason } }))
    const failed = page.locator('.messages .message.unsent')
    await write(page, 'zz-never words')
    const line = failed.locator('.send-failed')
    for (const reloaded of [false, true]) {
      if (reloaded) await page.reload()
      await line.locator('.send-failed-text', { hasText: 'This message cannot be sent · You cannot send messages here' }).waitFor()
      expect(await line.getByRole('button').allInnerTexts(), reloaded ? 'after a reload' : 'at once').toEqual(['!', 'Delete'])
    }
    for (const width of [1440, 900, 780]) {
      await page.setViewportSize({ width, height: 800 })
      const box = await line.evaluate((el) => { const r = el.getBoundingClientRect(), a = el.querySelector('.send-failed-act:last-child')!.getBoundingClientRect(), t = el.querySelector('.send-failed-text') as HTMLElement; return { height: Math.round(r.height), actIn: a.right <= r.right + 1 && a.width > 20, cut: t.scrollWidth > t.clientWidth } })
      expect(box, `at ${width}`).toEqual({ height: 20, actIn: true, cut: true })
    }
    // Its mark opens what is left to do: no Retry there either.
    await line.getByRole('button', { name: /This message cannot be sent/ }).click()
    const menu = page.locator('.sheet-layer .sheet')
    await menu.waitFor()
    expect(await menu.locator('.sheet-item').allInnerTexts()).toEqual(['Copy Text', 'Delete'])
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!ready)('a send held back as a likely secret is the exception: no failed row, its words go back into the box and the bar asks what to do', async () => {
  const { ctx, page } = await open('outbox-secret')
  try {
    await sends(page, async (route) => route.fulfill({ status: 409, json: { error: 'This looks like a secret', reason: 'looks_secret', spans: [{ start: 4, end: 14, kind: 'api_key' }] } }))
    await write(page, 'key zz-secret-1 here')
    await page.locator('.secret-bar').waitFor()
    await expect.poll(() => page.locator('.composer textarea').inputValue()).toBe('key zz-secret-1 here')
    expect(await page.locator('.messages .message.unsent').count()).toBe(0)
    expect(await page.evaluate(() => localStorage.getItem('outbox'))).toBeNull()
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!ready)('a phone, as Discord\'s: a failed send is the message with one red mark beside it and no line of words; a tap on the row or the mark opens the sheet, with the reason on one line', async () => {
  const owner = await pairedDevice(t.hub, 'outbox-phone')
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  try {
    const cookie = owner.cookie!, split = cookie.indexOf('=')
    await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
    const page = await ctx.newPage()
    await visit(page, `${owner.origin}/#/c/${demo.thread.id}`)
    await page.locator('.messages .message').first().waitFor()
    let status = 500
    await sends(page, async (route) => route.fulfill({ status, json: { error: status === 500 ? 'The hub could not take it' : 'You cannot send messages here' } }))
    await write(page, 'zz-phone refused')
    const failed = page.locator('.messages .message.unsent')
    await failed.waitFor()
    // The row: its words, dimmed, and the mark alone at its end, inside the row and beside the words.
    const row = await failed.evaluate((el) => {
      const r = el.getBoundingClientRect(), words = el.querySelector('.markdown')!, w = words.getBoundingClientRect(), m = el.querySelector('.send-failed-mark')!.getBoundingClientRect()
      const shown = (s: string) => [...el.querySelectorAll<HTMLElement>(s)].filter((x) => x.offsetParent !== null && x.getBoundingClientRect().width > 0).length
      return { text: shown('.send-failed-text'), acts: shown('.send-failed-act'), dim: getComputedStyle(words).opacity, tint: getComputedStyle(el).backgroundColor, markSize: [Math.round(m.width), Math.round(m.height)], markIn: m.top >= r.top && m.bottom <= r.bottom && m.right <= r.right, beside: m.left >= w.right, rowHeight: Math.round(r.height), wordsHeight: Math.round(w.height) }
    })
    expect(row).toMatchObject({ text: 0, acts: 0, dim: '0.5', tint: 'rgba(0, 0, 0, 0)', markSize: [16, 16], markIn: true, beside: true })
    // No line under the words: the row is as tall as its words need.
    expect(row.rowHeight - row.wordsHeight).toBeLessThan(40)
    // A tap on the words: Retry (this one may pass later), Copy Text, Delete; why on one line.
    await failed.locator('.markdown').tap()
    const sheet = page.locator('.sheet-layer .sheet')
    await sheet.waitFor()
    expect(await sheet.locator('.sheet-title').innerText()).toBe('Message failed to send')
    expect(await sheet.locator('.sheet-sub').innerText()).toBe('The hub could not take it')
    expect(await sheet.locator('.sheet-sub').evaluate((el) => Math.round(el.getBoundingClientRect().height))).toBeLessThanOrEqual(20)
    expect(await sheet.locator('.sheet-item').allInnerTexts()).toEqual(['Retry', 'Copy Text', 'Delete'])
    await sheet.locator('.sheet-item', { hasText: 'Delete' }).tap()
    await expect.poll(() => failed.count()).toBe(0)
    // No permission: the mark opens the same sheet, which has no Retry and says it cannot be sent.
    status = 403
    await page.waitForTimeout(400)
    await write(page, 'zz-phone never')
    await failed.waitFor()
    await failed.locator('.send-failed-mark').tap()
    await sheet.waitFor()
    expect(await sheet.locator('.sheet-title').innerText()).toBe('This message cannot be sent')
    expect(await sheet.locator('.sheet-sub').innerText()).toBe('You cannot send messages here')
    expect(await sheet.locator('.sheet-item').allInnerTexts()).toEqual(['Copy Text', 'Delete'])
    await sheet.locator('.sheet-item', { hasText: 'Delete' }).tap()
    await expect.poll(() => failed.count()).toBe(0)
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
