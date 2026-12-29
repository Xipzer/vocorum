// A row in a layer that has its own Back entry (a phone's drawer, sheet or page; an iPad's popover or
// form sheet) closes the layer and opens a page. Taking the layer's entry back lands a moment
// later; a page asked for before it has landed waits for it (layers.ts goTo). Pushed at once, the
// page went on the entry being left and the step back popped it: "Open to answer" in the Agents
// drawer closed the drawer and stayed on the channel, now and then, in WebKit, when the thread's
// messages came before the step had landed.
// Here the order is forced, with no clock: the step back is held until the page has been asked for.
// An address that comes from outside the app's own pages while such a step is on its way (a link,
// the shell, the address bar) cannot wait: it wins all the same, once.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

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


test.skipIf(!behaviour)('a phone: "Open to answer" in the Agents drawer opens the thread when its messages come before the drawer’s step back has landed', async () => {
  const x = await tapped(), p = x.p
  try {
    await x.come()
    await letGo(p)
    await endsOn(p, x.thread)
    await x.panel.waitFor({ state: 'detached' })
    await settle(p)
    expect(await hash(p)).toBe(x.thread)
    // Back from the thread is the channel he was on: the drawer's entry is gone, not left under it. The drawer he came from is
    // up again over it, with an entry of its own.
    expect(await p.evaluate(() => history.length)).toBe(x.entries)
    await p.goBack()
    await expect.poll(() => hash(p)).toBe(x.behind)
    await x.panel.waitFor()
    await expect.poll(() => p.evaluate(() => (history.state?.layers ?? []).length)).toBe(1)
    await p.goBack()
    await x.panel.waitFor({ state: 'detached' })
    expect(await hash(p)).toBe(x.behind)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a phone: of two pages asked for while the step back is on its way, the last is opened and only that one is added', async () => {
  const x = await tapped(), p = x.p
  try {
    await x.come()
    // The thread has been asked for and waits, and the list has closed for it. A second page is
    // asked for before the step lands: the list again, and another channel's row.
    const list = p.locator('.sidebar.open')
    await list.waitFor({ state: 'detached' })
    await p.getByRole('button', { name: 'Channels' }).filter({ visible: true }).first().tap()
    await list.waitFor()
    const other = f.demo.kimaki.id
    await p.locator(`.sidebar [data-nav="${other}"]`).first().tap()
    await list.waitFor({ state: 'detached' })
    await settle(p)
    await letGo(p)
    await endsOn(p, `#/c/${other}`)
    await settle(p)
    expect(await hash(p)).toBe(`#/c/${other}`)
    // The drawer's entry went and one page came: as many entries as with the drawer open.
    expect(await p.evaluate(() => history.length)).toBe(x.entries)
    await p.goBack()
    await expect.poll(() => hash(p)).toBe(x.behind)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a phone: a step back that never lands does not hold the page for ever, and the stack is right after it', async () => {
  const x = await tapped(), p = x.p
  try {
    await lose(p)
    await x.come()
    // Given up after a second: the thread opens, on the drawer's entry, which is then left behind.
    await expect.poll(() => hash(p), { timeout: 5000 }).toBe(x.thread)
    await x.panel.waitFor({ state: 'detached' })
    // Back steps over the entry left behind, to the channel he was on.
    await p.goBack()
    await expect.poll(() => hash(p)).toBe(x.behind)
    await x.panel.waitFor()
    await p.goBack()
    await x.panel.waitFor({ state: 'detached' })
    // And a layer opened after it still takes its own Back: Back closes it and keeps the channel.
    await p.keyboard.press('Control+i')
    const inbox = p.locator('.inbox-panel')
    await inbox.waitFor()
    await expect.poll(() => p.evaluate(() => (history.state?.layers ?? []).length)).toBe(1)
    await p.goBack()
    await inbox.waitFor({ state: 'detached' })
    expect(await hash(p)).toBe(x.behind)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a phone: an address that arrives from outside while a closed drawer’s step back is on its way wins, once', async () => {
  const { p, panel, behind, entries } = await drawer()
  try {
    // The drawer is closed by a tap on the dim: its entry is taken back, and that step is held.
    const title = (await p.locator('.sidebar .side-title-pill').boundingBox())!
    await p.touchscreen.tap(title.x + title.width / 2, title.y + title.height / 2)
    await panel.waitFor({ state: 'detached' })
    await expect.poll(() => held(p)).toBe(1)
    // An address set as a link or the app's shell sets it, not through the app's own pages.
    const other = `#/c/${f.demo.kimaki.id}`
    await p.evaluate(h => { location.hash = h }, other)
    await settle(p)
    await letGo(p)
    await endsOn(p, other)
    await settle(p)
    expect(await hash(p)).toBe(other)
    // One entry more than with the drawer open: the address, over the drawer's entry left behind.
    expect(await p.evaluate(() => history.length)).toBe(entries + 1)
    // Back steps over that entry, to the channel he was on, and stays.
    await p.goBack()
    await expect.poll(() => hash(p)).toBe(behind)
    await settle(p)
    expect(await hash(p)).toBe(behind)
    expect(await panel.count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
