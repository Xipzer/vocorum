// A step back of the Back stack (a drawer's entry taken back as a row in it is tapped) that is still on
// its way when something else happens (layers.ts; review batch550, part 13): an address from outside
// (a link, the shell) lost to a page of the app's own already waiting; and where the browser keeps no
// more entries (Chromium's 50) an address from outside was not known as one.
// KNOWN LIMIT, kept as the first case, skipped: a step given up after LAND_MS that lands later (a busy
// WKWebView) undoes the page that went on in its place, and Back then leaves the chat. Its landing
// cannot be told from his own Back onto that entry, and the app never overrides a move of his
// (J1): a late landing is the system's race, rarer than his Back, and stands.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'
import { NO_CHAT } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const NOW = new Date().toISOString()
const hash = (p: Page) => p.evaluate(() => location.hash)
const settle = (p: Page) => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
// The page's own history.back() is kept until the test lets it go; what the browser's Back does
// (goBack) is not touched.
type Held = { __held: Array<() => void>; __free: boolean; __landed: number }
const holdBack = (p: Page) => p.addInitScript(() => {
  const w = window as unknown as Held, back = history.back.bind(history)
  w.__held = []
  w.__free = false
  w.__landed = 0
  history.back = () => { if (w.__free) back(); else w.__held.push(back) }
  addEventListener('popstate', () => { w.__landed++ }, true)
})
const held = (p: Page) => p.evaluate(() => (window as unknown as Held).__held.length)
const letGo = (p: Page) => p.evaluate(() => {
  const w = window as unknown as Held
  w.__free = true
  w.__landed = 0
  for (const back of w.__held.splice(0)) back()
})
// Where he is once the step let go has landed: the address asked for, and only after a landing
// (before it, the address can read the same for another reason and prove nothing).
const endsOn = (p: Page, address: string) => expect.poll(() => p.evaluate(h => (window as unknown as Held).__landed > 0 && location.hash === h, address)).toBe(true)
// The step held so far never happens (no popstate will come for it); later ones go through.
const lose = (p: Page) => p.evaluate(() => {
  const w = window as unknown as Held
  w.__free = true
  w.__held.length = 0
})

// A phone on a channel, its list shown, the Agents drawer open on Waiting with one thread to answer
// in. The thread is not in memory, so the app waits for its messages before it goes there, and the
// test holds them. The row is tapped: the drawer closes and asks for its step back, which is held.
async function drawer() {
  const p = await f.page({ width: 390, height: 844 }, {}, { touch: true, ios: true })
  if (engine === 'webkit') await pairedEvents(f, p)
  const thread = f.demo.thread.id, behind = `#/c/${f.demo.website.id}`
  const sessions = [{ id: thread, title: 'Release notes for 2.4', machine: 'Studio', state: 'waiting', since: NOW, question: 'Which version name?' }]
  await p.route('**/client/overview*', r => r.fulfill({ json: { machines: [{ name: 'Studio', online: true, running: 0, waiting: 1, failed: 0 }], sessions } }))
  const messages = Promise.withResolvers<void>()
  await p.route(`**/channels/${thread}/messages*`, async r => { await messages.promise; await r.continue() })
  await holdBack(p)
  await f.go(p, behind)
  await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.user-panel > .agents-button').tap()
  const panel = p.locator('.agents-panel')
  await panel.getByRole('tab', { name: /^Waiting/ }).tap()
  await panel.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished.catch(() => {}))))
  const entries = await p.evaluate(() => history.length)
  return { p, panel, thread, behind, messages, entries }
}
async function tapped() {
  const { p, panel, thread, behind, messages, entries } = await drawer()
  await panel.locator('.ov-open').first().tap()
  await expect.poll(() => held(p)).toBe(1)
  // The messages come: the thread is asked for, with the step back still on its way.
  const come = async () => {
    const answered = p.waitForResponse(r => r.url().includes(`/channels/${thread}/messages`))
    messages.resolve()
    await (await answered).finished()
    await settle(p)
  }
  return { p, panel, thread: `#/c/${thread}`, behind, entries, come }
}


const backs = async (p: Page, n: number) => { const out: string[] = []; for (let i = 0; i < n; i++) { await p.goBack().catch(() => {}); await p.waitForTimeout(400); out.push(await hash(p)) } return out }
// He stays where he ended for a while: nothing comes after to undo it.
const stays = async (p: Page, address: string) => { await p.waitForTimeout(1500); expect(await hash(p)).toBe(address) }

test.skip('KNOWN LIMIT: a phone: a step back given up that lands late does not undo the page, and Back leaves it for the channel', async () => {
  const x = await tapped(), p = x.p
  try {
    await x.come()
    // Given up: the thread opens without it.
    await expect.poll(() => hash(p), { timeout: 5000 }).toBe(x.thread)
    await letGo(p)
    await endsOn(p, x.thread)
    await stays(p, x.thread)
    expect(await backs(p, 1)).toEqual([x.behind])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a phone: an address from outside during the step wins over a page already waiting for it', async () => {
  const x = await tapped(), p = x.p
  try {
    const other = `#/c/${f.demo.kimaki.id}`
    await x.come()
    await p.evaluate((h) => { location.hash = h }, other)
    await settle(p)
    await letGo(p)
    await endsOn(p, other)
    await stays(p, other)
    expect(await backs(p, 1)).toEqual([x.behind])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a phone: an address from outside during the step is known as one where the browser keeps no more entries', async () => {
  const x = await drawerFilled(60), p = x.p
  try {
    const other = `#/c/${f.demo.kimaki.id}`
    await x.panel.locator('.ov-open').first().tap()
    await expect.poll(() => held(p)).toBe(1)
    await p.evaluate((h) => { location.hash = h }, other)
    await settle(p)
    await letGo(p)
    await endsOn(p, other)
    await stays(p, other)
    expect(await backs(p, 1)).toEqual([x.behind])
  } finally { await p.context().close() }
}, 90_000)

// The browser has already worked out where the step goes as the address comes: it lands on the entry under the one it set off
// from, two below the address, and the closed layer's entry lies between.
test.skipIf(!behaviour)('a phone: an address from outside during the step is gone to, also where the step lands under the entry it set off from', async () => {
  const x = await tapped(), p = x.p
  try {
    const other = `#/c/${f.demo.kimaki.id}`
    await p.evaluate((h) => { location.hash = h }, other)
    await settle(p)
    await p.evaluate(() => {
      const w = window as unknown as Held
      w.__free = true
      w.__landed = 0
      w.__held.length = 0
      history.go(-2)
    })
    await endsOn(p, other)
    await stays(p, other)
    expect(await backs(p, 1)).toEqual([x.behind])
  } finally { await p.context().close() }
}, 60_000)

async function drawerFilled(fill: number) {
  const p = await f.page({ width: 390, height: 844 }, {}, { touch: true, ios: true })
  if (engine === 'webkit') await pairedEvents(f, p)
  const thread = f.demo.thread.id, behind = `#/c/${f.demo.website.id}`
  const sessions = [{ id: thread, title: 'Release notes for 2.4', machine: 'Studio', state: 'waiting', since: NOW, question: 'Which version name?' }]
  await p.route('**/client/overview*', r => r.fulfill({ json: { machines: [{ name: 'Studio', online: true, running: 0, waiting: 1, failed: 0 }], sessions } }))
  // Never answered: the thread is not asked for while the step is held.
  await p.route(`**/channels/${thread}/messages*`, async () => {})
  await holdBack(p)
  await f.go(p, behind)
  for (let i = 0; i < fill; i++) await p.evaluate((h) => { location.hash = h }, i % 2 ? behind : NO_CHAT)
  await p.evaluate((h) => { location.hash = h }, behind)
  await settle(p)
  await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.user-panel > .agents-button').tap()
  const panel = p.locator('.agents-panel')
  await panel.getByRole('tab', { name: /^Waiting/ }).tap()
  await panel.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished.catch(() => {}))))
  return { p, panel, behind }
}
