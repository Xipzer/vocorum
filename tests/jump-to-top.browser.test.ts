// Discord's Jump To Top is in a thread's More menu (its desktop thread menu, MENU-018), right under the app's own
// "Give to my agent…", which comes first wherever a thread's menu opens. It brings the
// thread's first message to the top of the view, also when that message is pages older than what is
// loaded, and the reader is no longer held at the newest. Synthetic threads on a test hub; a computer,
// and the iPhone app's page More, in both engines.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let long = { thread: '', first: '' }
// A thread whose first message has no row: its board's carrier (the chat draws the board, not it).
let boarded = { thread: '', carrier: '', first: '' }
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const thread = await f.demo.website.threads.create({ name: 'Long history' })
  const first = await thread.send('Where it began')
  for (let n = 0; n < 130; n++) await thread.send(`Update ${n}`)
  const withBoard = await f.demo.website.threads.create({ name: 'Board first' })
  const carrier = await withBoard.send({ content: 'Board updated', files: [{ name: 'board.panel.md', attachment: Buffer.from('---\npanel: board\ntitle: Plan\nv: 1\n---\n## Now\nWorking.\n') }] })
  const shown = await withBoard.send('The first line anyone reads')
  for (let n = 0; n < 130; n++) await withBoard.send(`Step ${n}`)
  await f.hub.events.flush()
  long = { thread: thread.id, first: first.id }
  boarded = { thread: withBoard.id, carrier: carrier.id, first: shown.id }
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

// The first message drawn, and how far below the top of the history it sits.
const atTop = (p: Page, id: string) => p.locator('.chat-history').filter({ visible: true }).first().evaluate((el, id) => {
  const row = document.getElementById(`m-${id}`)
  if (!row) return null
  return { scrollTop: Math.round(el.scrollTop), below: Math.round(row.getBoundingClientRect().top - el.getBoundingClientRect().top) }
}, id)

const check = async (p: Page, open: () => Promise<void>) => {
  await p.locator('#m-' + long.first).waitFor({ state: 'detached' })
  await open()
  const items = p.locator('.sheet-layer .sheet .sheet-item')
  await items.first().waitFor()
  expect((await items.allInnerTexts()).slice(0, 2).map((t) => t.split('\n')[0]!.trim())).toEqual(['Give to my agent…', 'Jump To Top'])
  await items.filter({ hasText: 'Jump To Top' }).click()
  await p.locator('.sheet-layer').waitFor({ state: 'detached' })
  await expect.poll(() => atTop(p, long.first), { timeout: 10_000 }).toMatchObject({ scrollTop: 0 })
  const got = (await atTop(p, long.first))!
  expect(got.below).toBeGreaterThanOrEqual(0)
  expect(got.below).toBeLessThan(400)
}

test.skipIf(!ready)("a computer: Jump To Top stands right under Give in a thread's More and brings its first message to the top", async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${long.thread}`)
    await p.locator('.chat-history [id^="m-"]').first().waitFor()
    await check(p, () => p.locator('.chat-header [aria-label="More"]').first().click())
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)("a phone: the page More's Jump To Top brings the thread's first message to the top", async () => {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${long.thread}`)
    await p.locator('.chat-history [id^="m-"]').first().waitFor()
    await check(p, async () => {
      await p.locator('.chat-header .chat-title').filter({ visible: true }).first().tap()
      await p.getByRole('button', { name: 'More options' }).filter({ visible: true }).first().tap()
    })
  } finally { await p.context().close() }
}, 60_000)

// batch510 N7: the first message is hidden in this view, so there is no row to go to. The top of the
// chat is the first message that is drawn, not a notice that the message is hidden.
test.skipIf(!ready)("a computer: Jump To Top in a thread whose first message is hidden goes to the first one shown", async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${boarded.thread}`)
    await p.locator('.chat-history [id^="m-"]').first().waitFor()
    // The hub knows the carrier for what it is.
    await expect.poll(() => p.evaluate(async (id) => (await (await fetch(`/client/threads/${id}/panels`)).json()).board?.versions?.length ?? 0, boarded.thread), { timeout: 15_000 }).toBeGreaterThan(0)
    await p.locator('#m-' + boarded.first).waitFor({ state: 'detached' })
    await p.locator('.chat-header [aria-label="More"]').first().click()
    await p.locator('.sheet-layer .sheet .sheet-item', { hasText: 'Jump To Top' }).first().click()
    await p.locator('.sheet-layer').waitFor({ state: 'detached' })
    await expect.poll(() => atTop(p, boarded.first), { timeout: 10_000 }).toMatchObject({ scrollTop: 0 })
    expect(await p.locator('#m-' + boarded.carrier).count()).toBe(0)
    expect(await p.getByText('That message is hidden in this view.').count()).toBe(0)
    expect((await atTop(p, boarded.first))!.below).toBeLessThan(400)
  } finally { await p.context().close() }
}, 60_000)
