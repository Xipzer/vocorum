// A chat this device opened before, opened again after more than a page of messages came while it
// was away (the app restarted, so it opens from the page the device kept): the history runs on
// from where he is to the newest message with no "Load more messages" button and no hole. What is
// missing loads by itself, page by page, nearest to where he reads first, and what he reads does
// not move while it does. A page that fails to load leaves a slim retry line in its place.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'
import { scrollRest } from './touch-kit.ts'

let f: Fold
let n = 0
let elsewhere: ThreadChannel

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  elsewhere = await f.demo.kimaki.threads.create({ name: 'Somewhere else' })
  await elsewhere.send('Elsewhere.')
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Mode = 'phone-app' | 'desktop'
const PHONE_APP: Mode = 'phone-app', DESKTOP: Mode = 'desktop'
const open = (mode: Mode) => (mode === 'phone-app' ? f.page('phone', {}, { touch: true, ios: true }) : f.page('desktop'))
const line = (label: string) => `${label}\nThe second line of ${label}.`

// More than comes with the newest page: with it come a hundred after the message he read last.
const MUCH = 260, HOLE = 150

// On to where what came with the page ends: the next one is asked for from there.
const toHole = async (p: Page, missed: { id: string }[]) => {
  const at = p.locator(`#m-${missed[95]!.id}`)
  await at.waitFor({ state: 'attached' })
  await history(p).evaluate((el) => el.dispatchEvent(new WheelEvent('wheel', { deltaY: 400, bubbles: true })))
  await at.evaluate((el) => el.scrollIntoView({ block: 'end' }))
}

async function thread(count: number) {
  const th = await f.demo.kimaki.threads.create({ name: `Away thread ${++n}` })
  const sent = []
  for (let i = 0; i < count; i++) sent.push(await th.send(line(`Before ${i}`)))
  return { th, sent }
}
async function post(th: ThreadChannel, count: number) {
  const sent = []
  for (let i = 0; i < count; i++) sent.push(await th.send(line(`Away ${i}`)))
  return sent
}
const keptDb = (p: Page) => p.evaluate(() => new Promise<number>((resolve) => {
  const r = indexedDB.open('vocorum-messages')
  r.onsuccess = () => {
    const db = r.result
    if (!db.objectStoreNames.contains('pages')) { db.close(); return resolve(0) }
    const c = db.transaction('pages').objectStore('pages').count()
    c.onsuccess = () => { db.close(); resolve(c.result) }
    c.onerror = () => { db.close(); resolve(-1) }
  }
  r.onerror = () => resolve(-1)
}))
const history = (p: Page) => p.locator('.chat .chat-history')
const top = (p: Page, id: string) => p.locator(`#m-${id}`).evaluate((el) => Math.round(el.getBoundingClientRect().top))
const ids = (p: Page) => history(p).locator('[id^="m-"]').evaluateAll((rows) => rows.map((r) => r.id.slice(2)))
const button = (p: Page) => p.getByRole('button', { name: /load more messages/i })
const fromBottom = (p: Page) => history(p).evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)

// Opened once and read to its end on this device, which keeps its last page; then, while he is in
// another chat, `away` messages come; then the app starts again and he opens the chat once more.
async function reopened(mode: Mode, before: number, away: number) {
  const { th, sent } = await thread(before)
  const p = await open(mode)
  await f.go(p, `#/c/${th.id}`)
  await p.locator(`#m-${sent.at(-1)!.id}`).waitFor()
  await expect.poll(() => keptDb(p), { timeout: 8000 }).toBeGreaterThan(0)
  await expect.poll(async () => (await f.hub.store.readState(f.owner))[th.id], { timeout: 15_000 }).toBe(sent.at(-1)!.id)
  await p.evaluate((id) => { location.hash = `#/c/${id}` }, elsewhere.id)
  await p.locator('.chat').getByText('Elsewhere.').waitFor()
  const missed = await post(th, away)
  await p.reload()
  await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  // Every frame from here on: was a "Load more messages" button anywhere?
  await p.evaluate(() => {
    const w = window as unknown as { __loadMore: number }
    w.__loadMore = 0
    const tick = () => {
      if ([...document.querySelectorAll('button')].some((b) => /load more messages/i.test(b.textContent ?? ''))) w.__loadMore++
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  await p.evaluate((id) => { location.hash = `#/c/${id}` }, th.id)
  await p.locator(`#m-${missed.at(-1)!.id}`).waitFor({ state: 'attached' })
  return { p, th, sent, missed, buttons: () => p.evaluate(() => (window as unknown as { __loadMore: number }).__loadMore) }
}

// Down the list a screen at a time, as a finger or wheel does, until the newest message.
async function readDown(p: Page) {
  for (let i = 0; i < 200 && (await fromBottom(p)) > 2; i++) {
    await history(p).evaluate((el) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: 400, bubbles: true })); el.scrollTop += el.clientHeight * 0.8 })
    await p.waitForTimeout(60)
    // He waits at an outline he sees.
    await expect.poll(() => outlined(p), { timeout: 10_000 }).toBe(false)
  }
}

for (const [name, mode] of [['a phone, as the app', PHONE_APP], ['a desktop', DESKTOP]] as const) {
  test.skipIf(!behaviour)(`${name}: a chat reopened after more than a page came while away runs on to the newest with no button and no hole, and what he reads stays put`, async () => {
    const { p, sent, missed, buttons } = await reopened(mode, 60, 160)
    try {
      // He is where he left off, at the last message he had read, with the new ones under it.
      const last = sent.at(-1)!.id
      await expect.poll(() => p.locator(`#m-${missed[0]!.id}`).count(), { timeout: 10_000 }).toBe(1)
      const held = await top(p, last)
      // What follows it came with it, and the rest loads by itself as he reads down to it.
      await expect.poll(() => p.locator(`#m-${missed[49]!.id}`).count(), { timeout: 10_000 }).toBe(1)
      expect(Math.abs((await top(p, last)) - held)).toBeLessThanOrEqual(2)
      // The New messages line is under the last message he read, over the first one he did not.
      const divider = await p.locator('.new-divider').evaluate((el) => el.nextElementSibling?.querySelector('[id^="m-"]')?.id ?? el.nextElementSibling?.id)
      expect(divider).toBe(`m-${missed[0]!.id}`)
      await readDown(p)
      // Every message from what he had to the newest, once each and in order.
      const shown = await ids(p)
      const from = shown.indexOf(last)
      expect(from).toBeGreaterThanOrEqual(0)
      expect(shown.slice(from)).toEqual([last, ...missed.map((m) => m.id)])
      expect(await buttons()).toBe(0)
      expect(await button(p).count()).toBe(0)
    } finally { await p.context().close() }
  }, 180_000)
}

// The same without a restart: he opens more than forty other chats in between, so this one is no
// longer held in memory and opens from the page the device kept, as after a restart.
test.skipIf(!behaviour)('a phone, as the app: reopened after forty other chats and more than a page of new messages, it runs on to the newest with no button', async () => {
  const { th, sent } = await thread(60)
  const others = []
  for (let i = 0; i < 42; i++) {
    const o = await f.demo.kimaki.threads.create({ name: `Visited ${n}-${i}` })
    others.push({ o, m: await o.send(`Visited ${i}.`) })
  }
  const p = await open(PHONE_APP)
  try {
    await f.go(p, `#/c/${th.id}`)
    await p.locator(`#m-${sent.at(-1)!.id}`).waitFor()
    await expect.poll(() => keptDb(p), { timeout: 8000 }).toBeGreaterThan(0)
    await expect.poll(async () => (await f.hub.store.readState(f.owner))[th.id], { timeout: 15_000 }).toBe(sent.at(-1)!.id)
    for (const { o, m } of others) {
      await p.evaluate((id) => { location.hash = `#/c/${id}` }, o.id)
      await p.locator(`#m-${m.id}`).waitFor()
    }
    const missed = await post(th, 160)
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, th.id)
    await p.locator(`#m-${missed.at(-1)!.id}`).waitFor({ state: 'attached' })
    await p.waitForTimeout(1500)
    expect(await button(p).count()).toBe(0)
    await readDown(p)
    // Whatever stretch is loaded, it has no hole: one run of the thread's messages, in order.
    const all = [...sent, ...missed].map((m) => m.id)
    const shown = (await ids(p)).filter((id) => all.includes(id))
    const from = all.indexOf(shown[0]!)
    expect(shown).toEqual(all.slice(from, from + shown.length))
    expect(shown.at(-1)).toBe(missed.at(-1)!.id)
  } finally { await p.context().close() }
}, 240_000)

test.skipIf(!behaviour)('a phone, as the app: a page that fails to load leaves a slim retry line, and the retry loads it', async () => {
  const { th } = await thread(60)
  const p = await open(PHONE_APP)
  try {
    await f.go(p, `#/c/${th.id}`)
    await expect.poll(() => keptDb(p), { timeout: 8000 }).toBeGreaterThan(0)
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, elsewhere.id)
    await p.locator('.chat').getByText('Elsewhere.').waitFor()
    const missed = await post(th, MUCH)
    let failing = true, refused = 0
    await p.route((u) => u.pathname === `/client/channels/${th.id}/messages` && u.searchParams.has('after'), (r) => failing
      ? (refused++, r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'The hub is busy' }) }))
      : r.continue())
    await p.reload()
    await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, th.id)
    await toHole(p, missed)
    const retry = p.locator('.history-gap .not-loaded').getByRole('button', { name: 'Retry' })
    await retry.waitFor({ state: 'attached' })
    expect(await button(p).count()).toBe(0)
    // The failed page waits for its line: it is not asked for again and again meanwhile.
    const asked = refused
    await p.waitForTimeout(1000)
    expect(refused).toBe(asked)
    failing = false
    await retry.evaluate((b) => (b as HTMLButtonElement).click())
    await expect.poll(() => p.locator(`#m-${missed[HOLE]!.id}`).count()).toBe(1)
    await expect.poll(() => retry.count()).toBe(0)
    await readDown(p)
    for (const m of missed) expect(await p.locator(`#m-${m.id}`).count()).toBe(1)
  } finally { await p.context().close() }
}, 180_000)

// A page that failed and its slim line: on a phone as the app, with a hub that can go away and come
// back (hub-gap.ts). The page asked for after where he is fails until `mend` is called.
async function failedPage() {
  const { th } = await thread(60)
  const p = await open(PHONE_APP)
  const gap = await hubGap(f, p, true)
  await f.go(p, `#/c/${th.id}`)
  await expect.poll(() => keptDb(p), { timeout: 8000 }).toBeGreaterThan(0)
  await p.evaluate((id) => { location.hash = `#/c/${id}` }, elsewhere.id)
  await p.locator('.chat').getByText('Elsewhere.').waitFor()
  const missed = await post(th, MUCH)
  let failing = true
  await p.route((u) => u.pathname === `/client/channels/${th.id}/messages` && u.searchParams.has('after'), (r) => (failing ? r.abort() : r.continue()))
  await p.reload()
  await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  await p.evaluate((id) => { location.hash = `#/c/${id}` }, th.id)
  await toHole(p, missed)
  const retry = p.getByRole('alert').filter({ hasText: "Couldn't load the messages." }).getByRole('button', { name: 'Retry' })
  await retry.waitFor({ state: 'attached' })
  // Nothing asks again by itself while nothing has changed: the line stays.
  failing = false
  await p.waitForTimeout(1500)
  expect(await retry.count()).toBe(1)
  expect(await p.locator(`#m-${missed[HOLE]!.id}`).count()).toBe(0)
  const filled = async () => {
    await expect.poll(() => p.locator(`#m-${missed[HOLE]!.id}`).count(), { timeout: 10_000 }).toBe(1)
    await expect.poll(() => retry.count()).toBe(0)
  }
  return { p, gap, filled }
}

test.skipIf(!behaviour)('a phone, as the app: a page that failed loads by itself once the hub is back, with no tap', async () => {
  const { p, gap, filled } = await failedPage()
  try {
    await gap.away()
    await gap.back()
    await filled()
  } finally { await p.context().close() }
}, 180_000)

for (const how of ['the page is shown again', 'the app says it is back at the front'] as const) {
  test.skipIf(!behaviour)(`a phone, as the app: a page that failed loads by itself when ${how}, with no tap`, async () => {
    const { p, filled } = await failedPage()
    try {
      if (how === 'the page is shown again') {
        for (const state of ['hidden', 'visible']) {
          await p.evaluate((state) => {
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' })
            document.dispatchEvent(new Event('visibilitychange'))
          }, state)
        }
      } else {
        await p.evaluate(() => window.dispatchEvent(new CustomEvent('vocorum:resumed', { detail: { hiddenMs: 60_000 } })))
      }
      await filled()
    } finally { await p.context().close() }
  }, 180_000)
}

// Whether the outline of what is missing shows in the view.
const outlined = (p: Page) => history(p).evaluate((el) => {
  const view = el.getBoundingClientRect()
  return [...el.querySelectorAll('[data-gap]')].some((mark) => { const r = mark.getBoundingClientRect(); return r.bottom > view.top && r.top < view.bottom })
})

// The page was asked for while he was below what is missing. By the time it comes he has read on across the
// outline to the older messages: they stay where they are, and he is not taken back to where he asked.
for (const [name, mode] of [['a phone, as the app', PHONE_APP], ['a desktop', DESKTOP]] as const)
  test.skipIf(!behaviour)(`${name}: he scrolls up past what is missing before its page comes, and stays where he got to`, async () => {
    const { p, sent } = await reopened(mode, 60, 420)
    try {
      const mark = history(p).locator('[data-gap]')
      const gate = Promise.withResolvers<void>()
      let asked = 0
      // To the newest messages this chat has here, then what comes next is held back.
      await mark.waitFor({ state: 'attached' })
      await history(p).evaluate((el) => { el.scrollTop = el.scrollHeight })
      await scrollRest(p, '.chat .chat-history')
      await p.route((u) => u.pathname.endsWith('/messages') && (u.searchParams.has('before') || u.searchParams.has('after')), async (route) => { asked++; await gate.promise; await route.fallback() })
      const up = (by: number) => history(p).evaluate((el, by) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -by, bubbles: true })); el.scrollTop -= by }, by)
      const older = () => p.evaluate((id) => { const el = document.querySelector('.chat .chat-history')!; return document.getElementById(`m-${id}`)!.getBoundingClientRect().bottom > el.getBoundingClientRect().bottom + 100 }, sent.at(-1)!.id)
      for (let i = 0; i < 200 && !(asked && await older()); i++) { await up(400); await p.waitForTimeout(40) }
      expect(asked).toBeGreaterThan(0)
      await scrollRest(p, '.chat .chat-history')
      const seen = await history(p).evaluate((el) => {
        const view = el.getBoundingClientRect().top
        // Not the oldest here: its name and the day over it go as the page before it lands.
        const row = [...el.querySelectorAll<HTMLElement>('[id^="m-"]')].slice(1).find((r) => r.getBoundingClientRect().top >= view)!
        return { id: row.id.slice(2), rows: el.querySelectorAll('[id^="m-"]').length }
      })
      expect(sent.some((m) => m.id === seen.id)).toBe(true)
      // The words he reads: the first message here loses its author's line once the ones before it come, above its words.
      const words = () => p.locator(`#m-${seen.id} .markdown`).first().evaluate((el) => Math.round(el.getBoundingClientRect().top))
      const was = await words()
      gate.resolve()
      await expect.poll(async () => (await ids(p)).length, { timeout: 10_000 }).toBeGreaterThan(seen.rows)
      await p.waitForTimeout(600)
      expect(Math.abs((await words()) - was)).toBeLessThanOrEqual(1)
    } finally { await p.context().close() }
  }, 120_000)

// Scrolled back up from the newest across what is still missing: it loads above him without
// moving what he reads, and back at the newest the list keeps only its newest pages, whole.
test.skipIf(!behaviour)('a desktop: what is missing above the newest loads as he scrolls up, without moving him; at the newest the far pages go, not a middle stretch', async () => {
  const { p, sent, missed, buttons } = await reopened(DESKTOP, 60, 420)
  try {
    // To the newest at once, past what is missing.
    await history(p).evaluate((el) => { el.scrollTop = el.scrollHeight })
    await p.keyboard.press('End')
    await expect.poll(() => fromBottom(p)).toBeLessThan(4)
    // Up a screen at a time to the oldest: every step loads what is next above, and the message at
    // the top of the view stays where it was while it does.
    for (let i = 0; i < 300 && !(await p.locator(`#m-${sent.at(-1)!.id}`).count() && await history(p).evaluate((el) => el.scrollTop < 10)); i++) {
      // WebKit glides a wheel step over about 300 ms: a step measured from rest to rest is that step
      // alone, not the end of the one before it.
      const measured = i % 5 === 0
      // He waits at an outline he sees: one he leaves behind stays until he comes near it again.
      await expect.poll(() => outlined(p), { timeout: 10_000 }).toBe(false)
      if (measured) await scrollRest(p, '.chat .chat-history')
      const row = await history(p).evaluate((el) => {
        const view = el.getBoundingClientRect().top
        return [...el.querySelectorAll<HTMLElement>('[id^="m-"]')].find((r) => r.getBoundingClientRect().top >= view)?.id.slice(2)
      })
      const was = row ? await top(p, row) : 0
      await p.mouse.move(700, 400)
      await p.mouse.wheel(0, -500)
      await p.waitForTimeout(80)
      if (row && measured) {
        await scrollRest(p, '.chat .chat-history')
        const moved = (await top(p, row)) - was
        // The wheel itself moved it by its step (or less, at the top), never further by a page landing.
        expect(moved).toBeGreaterThanOrEqual(0)
        expect(moved).toBeLessThanOrEqual(520)
      }
    }
    // On a busy machine two of his steps can fall into one, past an outline before its page is in. It waits until he
    // comes near it again: he goes back to each.
    for (let i = 0; i < 12 && await p.locator('.chat .history-gap').count(); i++) {
      await p.locator('.chat .history-gap').first().evaluate((gap) => {
        const el = gap.closest('.chat-history')!
        el.dispatchEvent(new WheelEvent('wheel', { deltaY: 300, bubbles: true }))
        el.scrollTop += gap.getBoundingClientRect().top - el.getBoundingClientRect().top - 200
      })
      await p.waitForTimeout(400)
    }
    const shown = await ids(p)
    const from = shown.indexOf(sent.at(-1)!.id)
    expect(from).toBeGreaterThanOrEqual(0)
    expect(shown.slice(from)).toEqual([sent.at(-1)!.id, ...missed.map((m) => m.id)])
    // Back at the newest: the far pages go, so what stays is the newest stretch, with nothing missing.
    await p.keyboard.press('End')
    await history(p).evaluate((el) => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')) })
    await expect.poll(async () => (await ids(p)).length, { timeout: 10_000 }).toBeLessThan(260)
    const kept = await ids(p)
    const at = missed.findIndex((m) => m.id === kept[0])
    expect(at).toBeGreaterThan(0)
    expect(kept).toEqual(missed.slice(at).map((m) => m.id))
    expect(await buttons()).toBe(0)
  } finally { await p.context().close() }
}, 240_000)

// Stills for the pair (FOLD_SHOTS=before|after): the chat where the button sat, on a phone as the app.
for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!stills)(`stills: a chat reopened after many messages came, on a phone as the app (${theme})`, async () => {
    const { th, sent } = await thread(40)
    const p = await f.page('phone', theme === 'vocorum' ? {} : { theme }, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${th.id}`)
      await p.locator(`#m-${sent.at(-1)!.id}`).waitFor()
      await expect.poll(() => keptDb(p), { timeout: 8000 }).toBeGreaterThan(0)
      await p.evaluate((id) => { location.hash = `#/c/${id}` }, elsewhere.id)
      await p.locator('.chat').getByText('Elsewhere.').waitFor()
      const missed = await post(th, 120)
      await p.reload()
      await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
      await p.evaluate((id) => { location.hash = `#/c/${id}` }, th.id)
      await p.locator(`#m-${missed.at(-1)!.id}`).waitFor({ state: 'attached' })
      await p.waitForTimeout(1500)
      // Half a screen on, as his finger takes him: the join between what he had and what came.
      await history(p).evaluate((el) => { el.scrollTop += el.clientHeight / 2 })
      await p.waitForTimeout(1500)
      await still(p, `16-no-gap-${theme}`)
    } finally { await p.context().close() }
  }, 180_000)
}
