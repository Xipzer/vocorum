// The app opened with no hub in reach: on a device he is signed in on it opens on what the device kept
// (kept-start.ts and message-cache.ts), says how old that is, and what he writes waits and goes once.
// Before, it showed only "Can't reach the hub". Nobody else is ever shown it, and it goes with a sign-out.

import { expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour } from './fold-kit.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { inTurn } from './helpers.ts'
import { leaps, watchOpening } from './leaps-kit.ts'
import { f, shots, HUB, start, since, whole, putAway, note, card, chat, say, kept, type Kept } from './kept-start-kit.ts'

for (const size of inTurn(['desktop', 'phone'] as const, 1)) test.skipIf(!behaviour)(`with no hub in reach the app opens on his last chat, and what he writes goes once when it is back (${size})`, async () => {
  const { p, lose, back } = await kept(size, true)
  const top = () => p.locator('.rail-home').count()
  expect(await top()).toBe(1)
  await lose()
  await p.reload()
  await chat(p).waitFor({ timeout: 6000 })
  await note(p).filter({ hasText: /Couldn’t connect to the hub\. Last updated \d/ }).waitFor()
  expect(await card(p).count()).toBe(0)
  // The servers stand where they stood: the button above them is there without the hub too.
  expect(await top()).toBe(1)
  const words = `Written with no hub ${size}`
  await p.locator('.footer textarea').fill(words)
  if (size === 'desktop') await p.locator('.footer textarea').press('Enter')
  else await p.getByRole('button', { name: 'Send', exact: true }).click()
  await p.getByText(words).first().waitFor()
  // Said once, at the top, and in full: no second notice over the box, on what he just wrote.
  expect(await p.locator('.snackbar').count()).toBe(0)
  expect(await note(p).locator('.offline-face').evaluate((n) => [...n.querySelectorAll('span')].some((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline'))).toBe(false)
  // Nothing drawn from the device pretends to be live.
  expect(await p.locator('.presence.online, .st.busy, .typing').count()).toBe(0)
  if (shots) await p.screenshot({ path: `${shots}/kept-start-${size}.png` })
  const sent = () => f.hub.twin.prisma.message.count({ where: { content: words } })
  expect(await sent()).toBe(0)
  await back()
  await expect.poll(sent, { timeout: 20_000 }).toBe(1)
  await expect.poll(() => note(p).count(), { timeout: 20_000 }).toBe(0)
  await chat(p).waitFor()
  await p.waitForTimeout(1500)
  expect(await sent()).toBe(1)
  expect(await p.locator('.message').filter({ hasText: words }).count()).toBeGreaterThan(0)
  await p.context().close()
}, 90_000)

// A window closed at once, a crash, a power cut: the page is not asked to keep anything any more.
test.skipIf(!behaviour)('a thread made a moment ago is in the list without the hub, one deleted is not, and nothing waits for the window to be put away', async () => {
  const gone = await f.demo.kimaki.threads.create({ name: 'Deleted in the meantime' })
  const { p, lose } = await kept('desktop', true)
  const row = (name: string) => p.locator('.channel-list [data-nav]').filter({ hasText: name })
  // The app started again: it goes on from what it finds, as all of it is ten megabytes on the disk.
  const first = (await start(p))!.write
  await p.reload()
  await expect.poll(async () => (await since(p))?.write, { timeout: 12_000 }).toBe(first)
  const made = await f.demo.kimaki.threads.create({ name: 'Made a moment ago' })
  await made.send('Its first words')
  await gone.delete()
  await expect.poll(async () => (await since(p))?.names, { timeout: 8000 }).toContain('Made a moment ago')
  await expect.poll(async () => (await since(p))?.gone, { timeout: 8000 }).toEqual([gone.id])
  expect((await start(p))!.write, 'the start it lies beside').toBe(first)
  await lose()
  await p.reload()
  await chat(p).waitFor({ timeout: 6000 })
  await row('Made a moment ago').first().waitFor({ timeout: 6000 })
  expect(await row('Deleted in the meantime').count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a start kept whole over a day ago is kept whole anew by the next one: what was taken away since is off the disk then', async () => {
  const { p } = await kept()
  const was = (await start(p))! as Kept & { at: number }
  await start(p, { ...was, at: Date.now() - 2 * 86_400_000 })
  await p.reload()
  await expect.poll(async () => (await start(p))!.write, { timeout: 12_000 }).not.toBe(was.write)
  expect([await whole(p), await since(p)]).toEqual([true, null])
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a device that is full is asked once at each leave, not again and again', async () => {
  const { p } = await kept()
  await p.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    ;(window as any).__asked = 0
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (key !== 'since') return put.call(this, value, key)
      ;(window as any).__asked++
      this.transaction.abort()
      throw new DOMException('Full', 'QuotaExceededError')
    }
  })
  await putAway(p)
  await p.waitForTimeout(2000)
  const asked = await p.evaluate(() => (window as any).__asked as number)
  expect(asked).toBeGreaterThan(0)
  expect(asked).toBeLessThan(4)
  await p.context().close()
}, 60_000)

// A number for each chat of the hub: hundreds of kilobytes, written by every start and every return.
test.skipIf(!behaviour)('how far he has read is written as he has read on, not by a start that finds the same', async () => {
  const { p } = await kept()
  await putAway(p)
  await p.addInitScript(() => {
    const set = Storage.prototype.setItem
    ;(window as any).__seen = 0
    Storage.prototype.setItem = function (k: string, v: string) { if (k.startsWith('seen:')) (window as any).__seen++; return set.call(this, k, v) }
  })
  const writes = () => p.evaluate(() => (window as any).__seen as number)
  await p.reload()
  await chat(p).waitFor()
  await p.waitForTimeout(2500)
  expect(await writes(), 'by the start').toBe(0)
  const { id } = await say('One more to read')
  await p.locator(`.message[id$="${id}"]`).waitFor()
  await p.waitForTimeout(500)
  await putAway(p)
  expect(await writes(), 'put away with something read').toBe(1)
  // The agent may have said something after it.
  const read = await p.evaluate(([chat]) => JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('seen:'))!)!)[chat!] as string, [f.demo.thread.id])
  expect(BigInt(read) >= BigInt(id), `${read} is not before ${id}`).toBe(true)
  await putAway(p)
  expect(await writes(), 'put away again').toBe(1)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a line that says nothing is not waited for: what is kept is there within a second or so, and after 2 s says that the connection is slow', async () => {
  const { p } = await kept()
  const seen = () => p.evaluate(() => (window as any).seen as { ran: number; chat?: number; kept?: number })
  await p.addInitScript(() => {
    const seen: { ran: number; chat?: number; kept?: number } = (window as any).seen = { ran: performance.now() }
    new MutationObserver(() => {
      if (document.querySelector('.chat .message')) seen.chat ??= performance.now()
      if (document.querySelector('.offline-age')) seen.kept ??= performance.now()
    }).observe(document, { childList: true, subtree: true })
  })
  // An answer that is only late, and one that never comes. One way in for both: WebKit's test browser sends a request without its cookie as one is taken away.
  let silent = false
  await p.route(HUB, async (r) => { if (!silent) { await new Promise((done) => setTimeout(done, 500)); await r.fallback() } })
  await p.reload()
  await p.locator('.footer textarea').waitFor({ timeout: 15_000 })
  expect((await seen()).kept).toBe(undefined)
  silent = true
  await p.reload()
  await chat(p).waitFor({ timeout: 9000 })
  await note(p).filter({ hasText: /^The connection is slow\.? Last updated \d/ }).waitFor()
  expect(await card(p).count()).toBe(0)
  // By the page's own clock; its reading and drawing of what is kept takes a busy machine a while.
  const { ran, chat: opened, kept: at } = await seen()
  expect(opened! - ran).toBeLessThan(at! - ran - 300)
  expect(at! - ran).toBeGreaterThan(1900)
  expect(at! - ran).toBeLessThan(4000)
  if (shots) await p.screenshot({ path: `${shots}/kept-start-silent.png` })
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a slow start on what is kept: the hub\'s own is there with its first answer, not asked for a second time', async () => {
  const { p } = await kept()
  try {
    const states: number[] = []
    await p.routeWebSocket('**/client/events', () => {})
    await p.route(HUB, async (r) => {
      if (/\/client\/state/.test(r.request().url())) states.push(Date.now())
      // The rest of the answer a moment after its first word.
      await new Promise((done) => setTimeout(done, r.request().url().endsWith('/auth/status') ? 3000 : 3400))
      await r.fallback()
    })
    await p.reload()
    await p.locator('.offline-age').first().waitFor({ timeout: 9000 })
    await p.locator('.offline-age').first().waitFor({ state: 'detached', timeout: 9000 })
    expect(states.length).toBe(1)
    expect(Date.now() - states[0]!, 'ms from the question to the page').toBeLessThan(5000)
  } finally { await p.context().close() }
}, 60_000)

for (const answers of [true, false]) test.skipIf(!behaviour)(`a start on the kept list asks once for all that stands beside the chats, ${answers ? 'with the hub\'s own state' : 'also where that state does not come'}`, async () => {
  const { p } = await kept('phone')
  try {
    await p.goto('about:blank')
    let early: string[] | undefined
    const asked: Record<string, number> = {}, lists = ['overview', 'schedules', 'bookmarks', 'requests', 'routines', 'services']
    await p.route(HUB, async (r) => {
      const list = new URL(r.request().url()).pathname.replace('/client/', '')
      if (lists.includes(list)) asked[list] = (asked[list] ?? 0) + 1
      if (list === 'state') {
        // What is kept stands by then.
        await p.locator('.offline-age, .sidebar [data-nav]').first().waitFor()
        await p.waitForTimeout(500)
        early ??= Object.keys(asked)
        if (!answers) return r.fulfill({ status: 500, json: { error: 'Not now' } })
      }
      await r.fallback()
    })
    await p.goto(f.origin)
    await expect.poll(() => Object.keys(asked).sort()).toEqual(lists.toSorted())
    expect(early, 'before the state came').toEqual([])
    await p.waitForTimeout(1000)
    if (answers) expect(asked).toEqual(Object.fromEntries(lists.map((list) => [list, 1])))
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`a hub whose first word comes just after what is kept: nothing says it is slow, and nothing moves as its own is there (${size})`, async () => {
  const { p } = await kept(size)
  try {
    await watchOpening(p, '.app > .chat')
    await p.addInitScript(() => {
      const seen: string[] = (window as any).seen = []
      const tell = (what: string) => void (seen.at(-1) !== what && seen.push(what))
      new MutationObserver(() => {
        if (document.querySelector('.offline-pill')) tell('pill')
        else if (document.querySelector('.chat .message')) tell('chat')
        else if (seen.length) tell('no chat')
      }).observe(document, { childList: true, subtree: true })
    })
    await p.routeWebSocket('**/client/events', (client) => void setTimeout(() => client.connectToServer(), 1300))
    let held = true
    const answered = new Promise<void>((done) => void p.route(HUB, async (r) => { if (held) await new Promise((on) => setTimeout(on, 1300)); await r.fallback(); if (/client.state/.test(r.request().url())) done() }))
    await p.reload()
    await chat(p).waitFor()
    await answered
    held = false
    await p.waitForTimeout(2500)
    expect(await p.evaluate(() => (window as any).seen)).toEqual(['chat'])
    expect((await leaps(p)).found).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

// Outlines say that something is on its way. With no hub in reach they stood for as long as he looked, and nothing came.
const shapes = (p: Page) => p.evaluate(() => [...document.querySelectorAll('.to-come, .shape-to-come, .skeleton-bar, .skeleton-avatar, .skeleton-block, .loading-mark')]
  .filter((e) => e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().height > 0).map((e) => `${e.className} in ${e.closest('[class*="panel"], .chat, .main-page')?.className}`))
const notHere = (p: Page) => p.locator('.not-here:visible')

test.skipIf(!behaviour)('phone: with no hub in reach a chat that is not kept says so in one line where its messages come, and they come by themselves', async () => {
  await f.demo.website.send('The tide turns at nine')
  const { p, lose, back } = await kept('phone')
  try {
    await lose()
    await p.reload()
    await chat(p).waitFor({ timeout: 6000 })
    await f.go(p, `#/c/${f.demo.website.id}`)
    const line = p.locator('.app > .chat').last().getByText('This chat is not on this device yet.')
    await line.waitFor()
    expect(await shapes(p)).toEqual([])
    const at = await line.evaluate((e) => { const box = e.getBoundingClientRect(), list = e.closest('.chat-history')!.getBoundingClientRect(); return { inside: box.top >= list.top && box.bottom <= list.bottom + 1, fromFoot: Math.round(list.bottom - box.bottom) } })
    expect(at.inside).toBe(true)
    expect(at.fromFoot).toBeLessThan(60)
    await back()
    await p.getByText('The tide turns at nine').waitFor({ timeout: 20_000 })
    await expect.poll(() => notHere(p).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: with no hub in reach no page stands in outlines that nothing can fill', async () => {
  const { p, lose, back } = await kept()
  try {
    await lose()
    await p.reload()
    await note(p).waitFor({ timeout: 15_000 })
    const left: Record<string, unknown> = {}, look = async (where: string) => { await p.waitForTimeout(700); const found = await shapes(p); if (found.length) left[where] = found }
    for (const tab of ['Stats', 'Services', 'Logs', 'Usage', 'Running', 'Today', 'Scheduled'] as const) { await openDashboardTab(p, tab); await look(tab) }
    await p.keyboard.press('Escape')
    await p.locator('.inbox-button:visible').first().click()
    await look('Notifications')
    expect(await notHere(p).count()).toBeGreaterThan(0)
    await p.keyboard.press('Escape')
    await p.keyboard.press('Control+Shift+F')
    await p.locator('.search-page-field input').fill('tide')
    await look('Search')
    expect(left).toEqual({})
    await back()
    await expect.poll(() => notHere(p).count(), { timeout: 20_000 }).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a device signed out meanwhile shows it no longer than until the hub says so, and keeps none of it', async () => {
  const { p, lose, back } = await kept()
  await lose()
  await p.reload()
  await chat(p).waitFor({ timeout: 6000 })
  await p.route('**/client/auth/status', (r) => r.fulfill({ json: { signedIn: false, device: null } }))
  await p.route('**/client/state', (r) => r.fulfill({ status: 401, json: { error: 'Sign in' } }))
  await back()
  await p.getByText('Sign in with passkey').waitFor({ timeout: 15_000 })
  expect(await chat(p).count()).toBe(0)
  expect(await start(p)).toBe(null)
  await p.context().close()
}, 60_000)

// 403 with the reason: removed from the hub. 401: how the app's own shell says that the hub takes this device no more.
for (const [who, status, json, words] of [
  ['a person who was removed from the hub', 403, { error: 'Forbidden', reason: 'not-a-member' }, 'You no longer have access here.'],
  ['the same, told by an address that answers the sign-in check', 200, { signedIn: false, device: null, reason: 'not-a-member' }, 'You no longer have access here.'],
  ['the app, once the hub takes its device no more', 401, { error: 'This device was signed out of the hub. Pair it again.' }, 'This device was signed out.'],
] as const) test.skipIf(!behaviour)(`${who} is not left on the chat he had open`, async () => {
  const { p, refuse } = await kept('phone')
  await p.evaluate(() => localStorage.setItem('draft:1', 'half a thought'))
  await refuse(status, json)
  // Said also after he opens it again.
  for (let i = 0; i < 2; i++) {
    await p.getByText('Sign in with passkey').waitFor({ timeout: 16_000 })
    await p.getByText(words, { exact: true }).waitFor()
    expect(await chat(p).count()).toBe(0)
    expect(await start(p)).toBe(null)
    await p.reload()
  }
  // Signed out he may come back to what he wrote; removed, nothing of his stays.
  expect(await p.evaluate(() => localStorage.getItem('draft:1'))).toBe(status === 401 ? 'half a thought' : null)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('the app, refused once for a moment, keeps the chat on the screen and what he writes', async () => {
  const { p, refuse, back } = await kept()
  await p.evaluate(() => { (window as any).same = true })
  await refuse(401, { error: 'This device was signed out of the hub. Pair it again.' })
  await note(p).waitFor()
  await p.waitForTimeout(1500)
  await back()
  await p.waitForTimeout(11_000)
  await chat(p).waitFor()
  expect(await p.evaluate(() => (window as any).same)).toBe(true)
  expect(await start(p)).not.toBe(null)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a refusal that can pass, and a hub that is away, take no chat from the screen', async () => {
  const { p, lose, back, refuse } = await kept()
  await refuse(403, { error: 'Forbidden: this device is not on an allowed Tailscale account' })
  await note(p).waitFor()
  await p.waitForTimeout(1500)
  await chat(p).waitFor()
  await back()
  await lose()
  await p.waitForTimeout(1500)
  await chat(p).waitFor()
  expect(await start(p)).not.toBe(null)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a window left open after a sign-out in another writes nothing back', async () => {
  const { p } = await kept()
  // Put away later, what changed since is kept; signed out, nothing is.
  expect(await since(p)).toBe(null)
  await putAway(p)
  await expect.poll(async () => (await since(p))?.write).toBe((await start(p))!.write)
  await p.evaluate(() => {
    localStorage.removeItem('messagesOwner')
    return new Promise((done) => { const r = indexedDB.deleteDatabase('vocorum-start'); r.onsuccess = r.onerror = r.onblocked = done })
  })
  await putAway(p)
  await p.waitForTimeout(800)
  // The whole one and what lies beside it are one database: it is not there at all.
  expect(await start(p)).toBe(null)
  expect(await p.evaluate(async () => (await indexedDB.databases()).map((d) => d.name))).not.toContain('vocorum-start')
  await p.context().close()
}, 60_000)
