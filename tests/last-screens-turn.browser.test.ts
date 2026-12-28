// When the last screen of each chat is asked for (last-screens.ts): one after the other, none before the line is good, those that did
// not come once more, and none that is not his any more.
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { kept, opened, threads } from './last-screens-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })
const { thread, clear } = threads(() => f)
afterEach(async () => { await clear() })

test.skipIf(!behaviour)('computer: a chat that is still being read as the others are to be kept holds them up for that long only', async () => {
  const slow = await thread('Slow to come', 'Here at last'), far = await thread('Far from him', 'Kept all the same')
  for (let i = 0; i < 9; i++) await thread(`Later than the far one ${i}`, 'Something')
  const { p } = await opened(f, 'desktop', 1)
  try {
    let came = () => {}
    const comes = new Promise<void>((done) => { came = done })
    await p.route(`**/channels/${slow.t.id}/messages**`, async (r) => { await comes; await r.continue() })
    await f.go(p, `#/c/${slow.t.id}`)
    await p.waitForTimeout(15_000)
    expect((await kept(p))?.[far.t.id]).toBeUndefined()
    came()
    await expect.poll(async () => (await kept(p))?.[far.t.id], { timeout: 30_000 }).toEqual(['Kept all the same'])
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('computer: a chat the hub could not give is asked for again soon, each time after a longer while', async () => {
  // The unread rows next to where he is are read ahead of him (next-chats.ts): none of those below is one.
  for (let i = 0; i < 5; i++) await thread(`Next to him 1 ${i}`, 'Something')
  const far = await thread('Not at once', 'There after all')
  for (let i = 0; i < 9; i++) await thread(`Later than that one ${i}`, 'Something')
  const { p } = await opened(f, 'desktop', 1), asked: number[] = []
  try {
    await p.route(`**/channels/${far.t.id}/messages**`, async (r) => {
      asked.push(performance.now())
      if (asked.length > 3) await r.continue()
      else await r.fulfill({ status: 500, json: { error: 'Not now' } })
    })
    await expect.poll(async () => (await kept(p))?.[far.t.id], { timeout: 80_000 }).toEqual(['There after all'])
    const waits = asked.slice(1, 4).map((at, i) => at - asked[i]!)
    // Each from the end of the run before.
    waits.forEach((wait, i) => expect(wait, `${waits}`).toBeGreaterThan(2900 * 2 ** i))
  } finally { await p.context().close() }
}, 150_000)

test.skipIf(!behaviour)('computer: a question from before a gap that is still open does not keep what came in it from the device', async () => {
  // The unread rows next to where he is are read ahead of him (next-chats.ts): none of those below is one.
  for (let i = 0; i < 5; i++) await thread(`Next to him 2 ${i}`, 'Something')
  const held = await thread('Held up', 'Slow in coming')
  for (let i = 0; i < 6; i++) await thread(`Between them ${i}`, 'Something')
  const mole = await thread('On the mole', 'Before the gap', 'Taken back in it')
  for (let i = 0; i < 6; i++) await thread(`Later than the mole ${i}`, 'Something')
  const { p, lose, back } = await opened(f, 'desktop', 1), now = async () => (await kept(p))?.[mole.t.id]
  try {
    let came = () => {}, asks = () => {}
    const comes = new Promise<void>((done) => { came = done }), asked = new Promise<void>((done) => { asks = done })
    await p.route(`**/channels/${held.t.id}/messages**`, async (r) => { asks(); await comes; await r.continue().catch(() => {}) })
    await asked
    await expect.poll(now, { timeout: 15_000 }).toEqual(['Before the gap', 'Taken back in it'])
    await lose()
    await mole.sent[1]!.delete()
    await back()
    await p.waitForTimeout(20_000)
    came()
    await expect.poll(now, { timeout: 40_000 }).toEqual(['Before the gap'])
  } finally { await p.context().close() }
}, 180_000)

test.skipIf(!behaviour)('computer: a chat taken from him while others are being kept is not asked for any more', async () => {
  // The unread rows next to where he is are read ahead of him (next-chats.ts): none of those below is one.
  for (let i = 0; i < 5; i++) await thread(`Next to him 3 ${i}`, 'Something')
  const closed = await thread('Closed meanwhile', 'Not for him now')
  for (let i = 0; i < 2; i++) await thread(`Later than the closed one ${i}`, 'Something')
  const held = await thread('First in turn', 'Slow in coming'), last = await thread('Before it', 'Something')
  const { p } = await opened(f, 'desktop', 1), asked: string[] = []
  try {
    let came = () => {}, asks = () => {}
    const comes = new Promise<void>((done) => { came = done }), waits = new Promise<void>((done) => { asks = done })
    await p.route(`**/channels/${held.t.id}/messages**`, async (r) => { asks(); await comes; await r.continue() })
    p.on('request', (r) => { if (r.url().includes('/messages?')) asked.push(r.url()) })
    await waits
    await closed.t.delete()
    await p.waitForTimeout(2000)
    came()
    // The run went past it.
    await expect.poll(async () => Boolean((await kept(p))?.[f.demo.thread.id]), { timeout: 30_000 }).toBe(true)
    expect(asked.filter((url) => url.includes(closed.t.id))).toEqual([])
    expect((await kept(p))![closed.t.id]).toBeUndefined()
    expect((await kept(p))![last.t.id]).toEqual(['Something'])
  } finally { await p.context().close() }
}, 120_000)
