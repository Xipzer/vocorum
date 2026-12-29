// An open page moves to the hub's new build by itself: after the hub is updated and the page's
// connection comes back, a page in use stays as it is, and reloads into the new build once it
// is hidden. An app on a computer does so while its window is hidden, and on a phone as he leaves it.
// Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides). Both engines (FOLD_ENGINE=webkit).
import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LOGIN, pairedDevice, waitFor, visit } from './helpers.ts'
import { signedContext } from './fold-kit.ts'
import { ready, startFresh, type Fresh } from './fresh-kit.ts'

let hub: Fresh['hub'], demo: Fresh['demo'], browser: Fresh['browser'], webDir: string, inApp: Fresh['inApp'], stop: Fresh['stop']
beforeAll(async () => { if (ready) ({ hub, demo, browser, webDir, inApp, stop } = await startFresh()) }, 90_000)
afterAll(() => stop?.())

test.skipIf(!ready)('after the hub is updated, a page in use keeps its build until it is hidden, then loads the new one', async () => {
  const owner = await pairedDevice(hub, 'fresh-1')
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  await signedContext(ctx, owner.cookie!, owner.origin)
  const page = await ctx.newPage()
  let gate = Promise.resolve(), resume = () => {}, cut = async () => {}, connects = 0
  await page.routeWebSocket('**/client/events', async client => {
    await gate
    const server = client.connectToServer()
    cut = async () => { await Promise.all([client.close({ code: 1000 }), server.close({ code: 1000 })]) }
    server.onMessage(raw => {
      if (JSON.parse(String(raw)).t === 'HELLO') connects++
      client.send(raw)
    })
  })
  const entry = () => page.locator('script[type="module"][src^="/assets/"]').getAttribute('src')
  const reconnect = async () => {
    const before = connects
    gate = new Promise<void>(r => { resume = r })
    await cut()
    resume()
    await waitFor(() => connects > before)
  }
  await visit(page, `${owner.origin}/#/c/${demo.thread.id}`)
  await page.locator('.messages .message').first().waitFor()
  await waitFor(() => connects > 0)
  const old = (await entry())!
  // A reconnect with the same build on the hub changes nothing, hidden or not.
  let loads = 0
  page.on('load', () => loads++)
  await reconnect()
  await page.waitForTimeout(500)
  expect(loads).toBe(0)

  // The hub gets a new build: the same script under a new name, named by its index.html. The parts of the program (web/src/parts.ts)
  // take from the old name, so it is that one script by both: a copy would run the app twice in one page.
  const fresh = old.replace(/\.js$/, '-next.js')
  fs.writeFileSync(path.join(webDir, fresh), `import './${path.basename(old)}'\n`)
  const index = path.join(webDir, 'index.html')
  fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace(old, fresh))

  // In view and just used: the page learns of the build on reconnecting and stays put.
  await page.mouse.click(640, 400)
  const asked = page.waitForResponse(r => new URL(r.url()).pathname === '/' && r.request().resourceType() === 'fetch')
  await reconnect()
  await asked
  await page.waitForTimeout(500)
  expect(loads).toBe(0)
  expect(await entry()).toBe(old)

  // Hidden: it moves to the new build, and lands on the same thread.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(() => loads, { timeout: 10_000 }).toBe(1)
  await page.locator('.messages .message').first().waitFor()
  expect(await entry()).toBe(fresh)
  expect(page.url()).toContain(`#/c/${demo.thread.id}`)
  await ctx.close()
}, 60_000)

test.skipIf(!ready)('a safe interface switch preserves a draft and two undelivered rows in order', async () => {
  const app = await inApp('fresh-pending', ['resumed'])
  const { page, owner } = app
  const pattern = '**/client/channels/*/messages'
  const box = page.locator('.composer textarea')
  const queued = async () => (await page.locator('.messages .message.sending .markdown').allInnerTexts()).map((text) => text.trim())
  const onHub = async () => (await owner.json<{ messages: Array<{ content: string }> }>(`/client/channels/${demo.thread.id}/messages?limit=50`))
    .messages.map((m) => m.content).filter((t) => t.startsWith('switch-test '))
  const rows = ['switch-test first', 'switch-test second']
  let refused = 0
  try {
    await page.route(pattern, (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      refused++
      return route.abort('internetdisconnected')
    })
    for (const text of rows) {
      await box.fill(text)
      await box.press('Enter')
      await expect.poll(() => box.inputValue()).toBe('')
    }
    await expect.poll(queued).toEqual(rows)
    await expect.poll(() => refused).toBeGreaterThan(0)
    await box.fill('a separate unsent draft')
    await app.resumed(2000)
    expect(await app.applied()).toBe(0)
    await box.blur()
    await app.resumed(2000)
    await expect.poll(app.loads).toBe(1)
    await expect.poll(queued).toEqual(rows)
    expect(await app.applied()).toBe(1)
    expect(await box.inputValue()).toBe('a separate unsent draft')
    expect(await onHub()).toEqual([])
    await page.unroute(pattern)
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(onHub).toEqual(rows)
    await expect.poll(queued).toEqual([])
    await app.reconnect()
    expect(await onHub()).toEqual(rows)
    expect(await box.inputValue()).toBe('a separate unsent draft')
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('tapping a notice for a gone destination cannot substitute a different chat', async () => {
  const app = await inApp('gone-destination', ['resumed'])
  const { page } = app
  try {
    await page.locator('.composer textarea').fill('keep this thought')
    await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', {
      data: { type: 'notification-click', channel_id: '999999999999999999', message_id: '888888888888888888' },
    })))
    await page.getByText('Channel unavailable', { exact: true }).first().waitFor({ timeout: 7500 })
    expect(await page.locator('.messages .message').count()).toBe(0)
    await page.evaluate((id) => { location.hash = `#/c/${id}` }, demo.thread.id)
    await expect.poll(() => page.locator('.composer textarea').inputValue()).toBe('keep this thought')
  } finally { await app.ctx.close() }
}, 30_000)

test.skipIf(!ready)('in an app that says when it comes to the front, a new interface waits for that: not when hidden or while typing, then at once, the draft kept', async () => {
  const app = await inApp('fresh-resumed', ['resumed'])
  const { page } = app
  try {
    const box = page.locator('.composer textarea')
    // Known on reconnecting, and hidden after: it stays.
    await app.reconnect()
    await app.hidden(true)
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    await app.hidden(false)
    // Back at the front while writing in the box: not now.
    await box.tap()
    await box.fill('half a thought')
    await app.resumed()
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    // Back at the front with the box put down (its text kept, focus elsewhere): not after a
    // moment away (a system menu had focus), but after a two-second switch to another app it
    // moves, once.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await app.resumed(400)
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    await app.resumed(2_000)
    await expect.poll(() => app.loads(), { timeout: 10_000 }).toBe(1)
    expect(await app.applied()).toBe(1)
    await page.locator('.messages .message').first().waitFor()
    expect(await box.inputValue()).toBe('half a thought')
    expect(page.url()).toContain(`#/c/${demo.thread.id}`)
    // The same interface again on the next return: no second reload.
    await app.resumed()
    expect([await app.applied(), app.loads()]).toEqual([1, 1])
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('on an iPhone a new interface comes as the page is shown again, before the app says he is back', async () => {
  const app = await inApp('fresh-shown', ['resumed'])
  const { page } = app
  try {
    const box = page.locator('.composer textarea')
    await box.tap()
    await box.fill('half a thought')
    await app.hidden(true)
    await page.waitForTimeout(1_000)
    // Writing: not now.
    await app.hidden(false)
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await app.hidden(true)
    await page.waitForTimeout(1_000)
    await app.hidden(false)
    await expect.poll(() => app.loads(), { timeout: 10_000 }).toBe(1)
    await page.locator('.messages .message').first().waitFor()
    // The app's word after it changes nothing.
    await app.resumed()
    expect([await app.applied(), app.loads()]).toEqual([1, 1])
    expect(await box.inputValue()).toBe('half a thought')
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('a refused interface switch can be retried on the next safe return without a reload loop', async () => {
  const app = await inApp('fresh-refused', ['resumed'], { refuseFirst: true })
  try {
    await app.resumed()
    expect([await app.applied(), app.loads()]).toEqual([1, 0])
    await app.reconnect()
    await app.resumed(400)
    expect([await app.applied(), app.loads()]).toEqual([1, 0])
    await app.resumed(2_000)
    await expect.poll(() => app.loads()).toBe(1)
    await app.page.locator('.messages .message').first().waitFor()
    await app.resumed()
    expect([await app.applied(), app.loads()]).toEqual([2, 1])
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('an app that does not say when it comes to the front keeps the browser rule: a new interface once the page is hidden', async () => {
  const app = await inApp('fresh-older-app', [])
  try {
    await app.page.mouse.click(200, 300)
    await app.reconnect()
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    await app.hidden(true)
    await expect.poll(() => app.loads(), { timeout: 10_000 }).toBe(1)
    expect(await app.applied()).toBe(1)
  } finally { await app.ctx.close() }
}, 60_000)

// The first message whose top is in view, and how far below the view's top it stands.
const readsAt = (page: Page) => page.locator('.messages').first().evaluate((list) => {
  const top = list.getBoundingClientRect().top
  const row = [...list.querySelectorAll('[id^="m-"]')].find((m) => m.getBoundingClientRect().top >= top)!
  return { id: row.id, y: Math.round(row.getBoundingClientRect().top - top), end: list.scrollHeight - list.clientHeight - list.scrollTop < 2 }
})
const longChat = async () => {
  for (let i = 0; i < 40; i++) await hub.twin.simulateUserMessage({ channelId: demo.website.id, userId: hub.options.config.ownerUserId, content: `Line ${i} of a long chat` })
}

test.skipIf(!ready)('on a computer the new page is there before he is back, and stands where he left it: his place in the chat and in the list, and his draft', async () => {
  await longChat()
  await demo.kimaki.send(`<@${hub.options.config.ownerUserId}> look at this`)
  for (let i = 0; i < 40; i++) await demo.kimaki.threads.create({ name: `Thread ${i}`, autoArchiveDuration: 1440 })
  const app = await inApp('fresh-away', ['resumed'], { computer: true, height: 600 })
  const { page } = app
  try {
    const box = page.locator('.composer textarea'), side = page.locator('.sidebar .channel-list').first()
    await page.goto(`${app.owner.origin}/#/c/${demo.website.id}`)
    await page.getByText('Line 39 of a long chat').first().waitFor()
    await box.fill('half a thought')
    await box.blur()
    await page.locator('.messages').first().hover()
    await page.mouse.wheel(0, -700)
    // Off the row of the chat he has open, which a start brings into sight.
    const opened = await side.evaluate((el) => el.scrollTop)
    await side.hover()
    await page.mouse.wheel(0, -200)
    await page.waitForTimeout(500)
    const was = await readsAt(page), listed = await side.evaluate((el) => el.scrollTop)
    const badges = () => page.evaluate(() => (window as unknown as { badges: number[] }).badges)
    // Once all it is made of has been read.
    await expect.poll(async () => (await badges()).at(-1) ?? 0).toBeGreaterThan(0)
    const waiting = (await badges()).at(-1)
    expect(was.end).toBe(false)
    expect(opened - listed).toBe(200)
    expect(listed).toBeGreaterThan(100)
    // On his way through another window: not yet.
    await app.hidden(true)
    await page.waitForTimeout(1_000)
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    await expect.poll(() => app.loads(), { timeout: 10_000 }).toBe(1)
    await expect.poll(() => readsAt(page).catch(() => null)).toEqual(was)
    // The icon kept its number: the new page counts nothing before it has read all.
    await expect.poll(badges).toEqual([waiting])
    // Back: it is the page he has, and nothing in it moves or loads.
    await page.evaluate(() => { (window as unknown as { same: boolean }).same = true })
    await app.hidden(false)
    await app.resumed(5_000)
    expect([await app.applied(), app.loads(), await page.evaluate(() => (window as unknown as { same?: boolean }).same)]).toEqual([1, 1, true])
    expect(await readsAt(page)).toEqual(was)
    expect(await side.evaluate((el) => el.scrollTop)).toBe(listed)
    expect(await box.inputValue()).toBe('half a thought')
    // At the end he is at the end, and what comes later while he is away is there too, each build once.
    await page.locator('.messages').first().hover()
    await page.mouse.wheel(0, 5_000)
    await expect.poll(async () => (await readsAt(page)).end).toBe(true)
    await app.hidden(true)
    await page.waitForTimeout(2_200)
    expect(app.loads()).toBe(1)
    await app.fetched(8)
    await app.reconnect()
    await expect.poll(() => app.loads()).toBe(2)
    await page.getByText('Line 39 of a long chat').first().waitFor()
    await page.waitForTimeout(2_200)
    await app.fetched(9)
    await app.reconnect()
    await expect.poll(() => app.loads()).toBe(3)
    await page.getByText('Line 39 of a long chat').first().waitFor()
    await app.hidden(false)
    await app.resumed(60_000)
    expect([await app.applied(), app.loads(), (await readsAt(page)).end]).toEqual([3, 3, true])
  } finally { await app.ctx.close() }
}, 90_000)

test.skipIf(!ready)('the page of a new version asks only for what differs from what the page before it had', async () => {
  for (let part = 0; part < 3; part++) await demo.thread.send(Array.from({ length: 40 }, (_, line) => `Heron ${part}.${line}: seen from the jetty at low tide`).join('\n'))
  const app = await inApp('fresh-handed', ['resumed'], { computer: true })
  const { page } = app, had: string[] = [], first: string[] = []
  try {
    // What is long enough is packed when nothing else is to do.
    await page.waitForTimeout(1_500)
    page.on('request', (r) => {
      const { pathname, search } = new URL(r.url()), names = r.headers()['x-vocorum-had']
      if (app.loads() && pathname === `/client/channels/${demo.thread.id}/messages` && /[?&]read=/.test(search)) first.push(names ? 'names it' : 'names none')
      if (app.loads() && names) had.push(pathname)
    })
    await app.hidden(true)
    await expect.poll(() => app.loads(), { timeout: 10_000 }).toBe(1)
    await page.locator('.messages .message').first().waitFor({ state: 'attached' })
    // The open chat first of all, asked for ahead of the page itself.
    await expect.poll(() => first[0], { timeout: 5_000 }).toBe('names it')
    expect(had.length).toBeGreaterThan(0)
    expect(await page.evaluate(() => sessionStorage.getItem('held:handed'))).toBeNull()
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('on a computer nothing moves in his hand: back after a second the new page comes as it always did', async () => {
  const app = await inApp('fresh-passing', ['resumed'], { computer: true })
  try {
    await app.hidden(true)
    await app.page.waitForTimeout(700)
    await app.hidden(false)
    await app.page.waitForTimeout(2_500)
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    await app.resumed(1_000)
    await expect.poll(() => app.loads()).toBe(1)
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('on a computer the new page waits while he is away for all a reload would take from him', async () => {
  const app = await inApp('fresh-waits', ['resumed'], { computer: true })
  const { page } = app
  const box = page.locator('.composer textarea')
  const away = async () => {
    await app.hidden(true)
    await page.waitForTimeout(2_200)
    const did = [await app.applied(), app.loads()]
    await app.hidden(false)
    return did
  }
  try {
    // A box he writes in.
    await box.fill('half a thought')
    expect(await away()).toEqual([0, 0])
    await box.fill('')
    // A panel, and it is still there.
    await page.getByRole('button', { name: 'Members', exact: true }).click()
    await page.locator('.side-panel').waitFor()
    expect(await away()).toEqual([0, 0])
    expect(await page.locator('.side-panel').count()).toBe(1)
    await page.keyboard.press('Escape')
    await page.locator('.side-panel').waitFor({ state: 'detached' })
    // Words in another box than the message box.
    await page.evaluate(() => document.body.append(Object.assign(document.createElement('textarea'), { id: 'other', value: 'a new name' })))
    expect(await away()).toEqual([0, 0])
    await page.evaluate(() => document.getElementById('other')!.remove())
    // A sound he stopped halfway.
    await page.evaluate(() => {
      const sound = Object.assign(document.createElement('audio'), { id: 'sound' })
      Object.defineProperty(sound, 'played', { value: { length: 1 } })
      document.body.append(sound)
    })
    expect(await away()).toEqual([0, 0])
    await page.evaluate(() => document.getElementById('sound')!.remove())
    // A file on its way up.
    let letGo = () => {}
    const gate = new Promise<void>((done) => { letGo = done })
    await page.route('**/client/uploads**', async (route) => { await gate; await route.fallback().catch(() => {}) })
    await page.locator('.composer input[type="file"]').first().setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') })
    await page.waitForTimeout(500)
    expect(await away()).toEqual([0, 0])
    letGo()
    await page.waitForTimeout(1_000)
    // None of it left: the next time he is away.
    await app.hidden(true)
    await expect.poll(() => app.loads(), { timeout: 10_000 }).toBe(1)
    expect(await app.applied()).toBe(1)
  } finally { await app.ctx.close() }
}, 90_000)

test.skipIf(!ready)('on a computer a build the app does not take while he is away is not tried again until he is back', async () => {
  const app = await inApp('fresh-refused-away', ['resumed'], { computer: true, refuseFirst: true })
  try {
    await app.hidden(true)
    await app.page.waitForTimeout(2_200)
    expect([await app.applied(), app.loads()]).toEqual([1, 0])
    await app.reconnect()
    await app.reconnect()
    expect([await app.applied(), app.loads()]).toEqual([1, 0])
    await app.hidden(false)
    await app.resumed(10_000)
    await expect.poll(() => app.loads()).toBe(1)
    expect(await app.applied()).toBe(2)
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('on a phone the new page comes at the return, never while the app is put away, in an app that would count a page it does not show as one that failed', async () => {
  const app = await inApp('fresh-phone-away', ['resumed'])
  try {
    await app.hidden(true)
    await app.page.waitForTimeout(2_500)
    await app.reconnect()
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    await app.hidden(false)
    await expect.poll(() => app.loads()).toBe(1)
    expect(await app.applied()).toBe(1)
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('on a phone the new page comes as he leaves, once all he had is on the device, and he comes back to it', async () => {
  const app = await inApp('fresh-phone-leaves', ['resumed', 'trial-in-front'])
  const { page } = app
  try {
    await page.locator('.composer textarea').fill('half a thought')
    await page.locator('.composer textarea').blur()
    await page.evaluate(() => {
      let open = 0
      const begin = IDBDatabase.prototype.transaction, invoke = (window as any).__TAURI_INTERNALS__.invoke
      IDBDatabase.prototype.transaction = function (...args) {
        const tx = begin.apply(this, args)
        if (tx.mode !== 'readonly') {
          open++
          sessionStorage.setItem('test:wrote', 'yes')
          for (const end of ['complete', 'abort']) tx.addEventListener(end, () => open--)
        }
        return tx
      };
      (window as any).__TAURI_INTERNALS__.invoke = (cmd: string, args: unknown) => {
        if (cmd === 'ui_apply') sessionStorage.setItem('test:open', String(open))
        return invoke(cmd, args)
      }
    })
    await app.hidden(true)
    await expect.poll(() => app.loads(), { timeout: 10_000 }).toBe(1)
    await page.locator('.messages .message').first().waitFor({ state: 'attached' })
    expect(await page.evaluate(() => [sessionStorage.getItem('test:wrote'), sessionStorage.getItem('test:open')])).toEqual(['yes', '0'])
    await page.evaluate(() => { (window as unknown as { same: boolean }).same = true })
    await app.hidden(false)
    await app.resumed(60_000)
    expect([await app.applied(), app.loads(), await page.evaluate(() => (window as unknown as { same?: boolean }).same)]).toEqual([1, 1, true])
    expect(await page.locator('.composer textarea').inputValue()).toBe('half a thought')
    expect(page.url()).toContain(`#/c/${demo.thread.id}`)
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('on a phone a page that could not go as he left does not go in his hand but the next time he leaves; at a return only after an hour', async () => {
  const app = await inApp('fresh-phone-next', ['resumed', 'trial-in-front'])
  const { page } = app, box = page.locator('.composer textarea')
  // He writes as he leaves, and has put the keyboard away before the page hears that he is back.
  const leaves = async (hours = 0) => {
    await box.fill('half a thought')
    await box.focus()
    await app.hidden(true)
    await page.waitForTimeout(500)
    await box.evaluate((el, hours) => { const now = Date.now; Date.now = () => now() + hours * 3_600_000; el.blur() }, hours)
    await app.hidden(false)
    await app.resumed(60_000)
    await page.waitForTimeout(1_000)
  }
  try {
    await leaves()
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    await leaves(1.1)
    await expect.poll(() => app.loads()).toBe(1)
  } finally { await app.ctx.close() }
  const next = await inApp('fresh-phone-next-2', ['resumed', 'trial-in-front'])
  try {
    await next.hidden(false)
    await next.resumed(60_000)
    await next.page.waitForTimeout(1_000)
    expect([await next.applied(), next.loads()]).toEqual([0, 0])
    await next.hidden(true)
    await expect.poll(() => next.loads()).toBe(1)
  } finally { await next.ctx.close() }
}, 60_000)

for (const features of [['resumed'], ['resumed', 'trial-in-front']]) test.skipIf(!ready)(`on a phone the camera or a list of files over the page is no leaving, in an app that has ${features.join(' and ')}: the file he chooses comes to the page that asked for it`, async () => {
  const app = await inApp(`fresh-phone-file-${features.length}`, features)
  const { page } = app
  try {
    const asked = page.waitForEvent('filechooser')
    await page.evaluate(() => document.querySelector<HTMLInputElement>('.composer input[type="file"]')!.click())
    const files = await asked
    await app.hidden(true)
    await page.waitForTimeout(1_500)
    await app.hidden(false)
    await app.resumed(5_000)
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    await files.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') })
    await page.getByText('notes.txt').first().waitFor()
    // It is up. He leaves, and the next page has it too.
    await page.waitForTimeout(1_000)
    await app.hidden(true)
    await page.waitForTimeout(1_200)
    await app.hidden(false)
    await expect.poll(() => app.loads(), { timeout: 10_000 }).toBe(1)
    await page.getByText('notes.txt').first().waitFor()
  } finally { await app.ctx.close() }
}, 60_000)
