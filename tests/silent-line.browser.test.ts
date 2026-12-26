// The event line is open and says nothing (a proxy that holds it): the hub has answered all the same, so a chat opens on
// its messages and at his place, and does not wait for a word that never comes.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const lines = Array.from({ length: 48 }, (_, i) => `Line ${i + 1} of the harbour log, with a few words more so that it fills some room`)
async function silent(size: 'desktop' | 'phone', read?: number, at?: string) {
  // The first page on a hub reads all there is; what is made after it is new.
  const first = await f.page(size)
  await f.go(first, `#/c/${f.demo.website.id}`)
  const thread = await f.demo.kimaki.threads.create({ name: 'Harbour log' }), ids: string[] = []
  for (const line of lines) ids.push((await thread.send(line)).id)
  const p = await f.page(size), asked: string[] = []
  await p.routeWebSocket('**/client/events', () => { asked.push('line') })
  const reads = { at: read, hold: undefined as Promise<void> | undefined, answered: 0 }
  await rewriteState(p, (state) => {
    const { [thread.id]: _, ...others } = state.read ?? {}
    reads.answered++
    return { ...state, read: reads.at === undefined ? others : { ...others, [thread.id]: ids[reads.at]! } }
  })
  await p.route('**/client/state', async (r) => { await reads.hold; await r.fallback() })
  await f.go(p, `#/c/${at ?? thread.id}`)
  await expect.poll(() => asked.length).toBeGreaterThan(0)
  return { p, ids, reads, thread: thread.id, close: async () => { await p.context().close(); await first.context().close() } }
}

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: a chat never read shows its messages while the event line says nothing`, async () => {
  const { p, ids, close } = await silent(size)
  try {
    await p.locator(`#m-${ids.at(-1)}`).waitFor({ timeout: 8000 })
    expect(await p.getByText('Loading messages').count()).toBe(0)
  } finally { await close() }
}, 60_000)

test.skipIf(!behaviour)('a chat read up to its fifth message opens there while the event line says nothing', async () => {
  const { p, ids, close } = await silent('phone', 4)
  try {
    await p.locator('.new-divider').waitFor({ timeout: 8000 })
    await expect.poll(() => p.locator(`#m-${ids[4]}`).evaluate((el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight / 2 })).toBe(true)
    expect(await p.locator(`#m-${ids.at(-1)}`).evaluate((el) => el.getBoundingClientRect().top > innerHeight)).toBe(true)
  } finally { await close() }
}, 60_000)

test.skipIf(!behaviour)('brought to the front with that line, a chat opens where he has read to by then, not before', async () => {
  const { p, ids, thread, close, reads } = await silent('phone', 4, f.demo.website.id)
  try {
    await expect.poll(() => reads.answered).toBeGreaterThan(0)
    await p.locator('.composer textarea').first().waitFor()
    // Away, he reads on elsewhere. The hub takes its time to say so.
    const show = (hidden: boolean) => p.evaluate((hidden) => { Object.defineProperty(document, 'hidden', { configurable: true, value: hidden }); Object.defineProperty(document, 'visibilityState', { configurable: true, value: hidden ? 'hidden' : 'visible' }); document.dispatchEvent(new Event('visibilitychange')) }, hidden)
    await show(true)
    reads.at = 30
    const before = reads.answered
    let go = () => {}
    reads.hold = new Promise<void>((r) => { go = r })
    await show(false)
    await p.evaluate((to) => { location.hash = to }, `#/c/${thread}`)
    await p.locator(`#m-${ids[4]}`).waitFor()
    go()
    await expect.poll(() => reads.answered).toBeGreaterThan(before)
    await expect.poll(() => p.locator(`#m-${ids[30]}`).evaluate((el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight / 2 })).toBe(true)
  } finally { await close() }
}, 60_000)
