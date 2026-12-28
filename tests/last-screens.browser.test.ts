// Every chat that stands in his lists opens with its last screen, also with no hub in reach (last-screens.ts): not only those he
// was in lately on this device. What is kept stays true by what the hub tells, and goes with his access and his sign-in.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Kept = Record<string, string[]>
/** What is on the device, by chat. Null: the store is gone. */
const kept = (p: Page) => p.evaluate(async () => {
  if (!(await indexedDB.databases()).some((d) => d.name === 'vocorum-screens')) return null
  return new Promise<Record<string, string[]>>((done, fail) => {
    const open = indexedDB.open('vocorum-screens')
    open.onerror = () => fail(open.error)
    open.onsuccess = () => {
      const all = open.result.transaction('screens').objectStore('screens').getAll()
      all.onsuccess = () => { open.result.close(); done(Object.fromEntries(all.result.map((s) => [s.channelId, s.messages.map((m: { content: string }) => m.content)]))) }
    }
  })
}) as Promise<Kept | null>
const hidden = (p: Page) => p.evaluate(() => void window.dispatchEvent(new Event('pagehide')))
const putAway = (p: Page) => p.evaluate(() => {
  const now = performance.now.bind(performance)
  performance.now = () => now() + 120_000
  window.dispatchEvent(new Event('pagehide'))
})
async function opened(size: 'desktop' | 'phone', hours = 0) {
  const p = await f.page(size), lines = new Set<{ close: () => unknown }>()
  let away = false
  await p.routeWebSocket('**/client/events', (line) => { if (away) return void line.close(); line.connectToServer(); lines.add(line) })
  await p.addInitScript((ms) => { const now = Date.now; Date.now = () => now() + ms }, hours * 3_600_000)
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator('.chat-history .message').first().waitFor()
  return { p, lose: async () => { away = true; await p.route('**/client/**', (r) => r.abort()); for (const line of lines) await line.close() }, back: async () => { away = false; await p.unroute('**/client/**') } }
}
const thread = async (name: string, ...lines: string[]) => {
  const t = await f.demo.kimaki.threads.create({ name }) as ThreadChannel
  const sent = []
  for (const line of lines) sent.push(await t.send(line))
  return { t, sent }
}

test.skipIf(!behaviour)('phone: a chat he never opened here opens with what was written last, as it reads now, and with no hub in reach', async () => {
  const lamps = await thread('Harbour lamps', 'The first lamp is lit', 'The second lamp is out', 'A word too many')
  const closed = await thread('An old one', 'Long over')
  await closed.t.setArchived(true)
  const pinned = await thread('Closed and pinned', 'Always at hand')
  await pinned.t.setArchived(true)
  const wiped = await thread('Taken back', 'Never mind')
  await wiped.sent[0]!.delete()
  const { p, lose, back } = await opened('phone')
  try {
    expect(await p.evaluate((id) => fetch(`/client/favourites/${id}`, { method: 'PUT' }).then((r) => r.ok), pinned.t.id)).toBe(true)
    await expect.poll(async () => (await kept(p))?.[lamps.t.id]?.length, { timeout: 40_000 }).toBeGreaterThan(2)
    await expect.poll(async () => (await kept(p))?.[pinned.t.id], { timeout: 20_000 }).toContain('Always at hand')
    expect((await kept(p))![closed.t.id], 'a closed thread is not asked for').toBeUndefined()
    // Told over the line: nothing is asked again.
    let asked = 0
    p.on('request', (r) => { if (r.url().includes(`/channels/${lamps.t.id}/messages`)) asked++ })
    await lamps.sent[1]!.edit('The second lamp is lit too')
    await lamps.sent[2]!.delete()
    await lamps.t.send('All of them are lit')
    await p.waitForTimeout(1500)
    await putAway(p)
    // A slow line tells of the last one only after that.
    await expect.poll(async () => { await hidden(p); return (await kept(p))![lamps.t.id]!.filter((line) => /lamp|lit|many/.test(line)) }, { timeout: 15_000 }).toEqual(['The first lamp is lit', 'The second lamp is lit too', 'All of them are lit'])
    expect(asked).toBe(0)
    await p.waitForTimeout(1500)
    await lose()
    await p.reload()
    await p.locator('.offline-notice').waitFor({ timeout: 15_000 })
    await f.go(p, `#/c/${lamps.t.id}`)
    await p.getByText('All of them are lit').waitFor({ timeout: 5000 })
    expect(await p.locator('.chat-history').getByText('The second lamp is lit too').count()).toBe(1)
    expect(await p.locator('.chat-history').getByText('A word too many').count()).toBe(0)
    // One with nothing left in it is not called unknown.
    await f.go(p, `#/c/${wiped.t.id}`)
    await p.locator('.app > .chat').last().locator('.start-icon').waitFor({ timeout: 5000 })
    await f.go(p, `#/c/${lamps.t.id}`)
    // And goes on from there once the hub is back.
    await lamps.t.send('Out again at dawn')
    await back()
    await p.locator('.chat-history').getByText('Out again at dawn').waitFor({ timeout: 25_000 })
    expect(await p.locator('.chat-history').getByText('All of them are lit').count()).toBe(1)
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('computer: after a gap only what was written in it is asked for, and nothing where nothing was', async () => {
  const quiet = await thread('Nothing new here', 'Still the same'), tides: ThreadChannel[] = []
  // More than are read ahead of him (next-chats.ts).
  for (let i = 0; i < 9; i++) tides.push((await thread(`Tide table ${i}`, 'High at nine')).t)
  // An hour after all of it was written: nobody edits it any more.
  const { p, lose, back } = await opened('desktop', 1), all = [quiet.t, ...tides]
  try {
    await expect.poll(async () => { const now = await kept(p); return all.filter((t) => now?.[t.id]).length }, { timeout: 60_000 }).toBe(all.length)
    const asked: string[] = [], answers: string[] = []
    p.on('request', (r) => { if (r.url().includes('/messages?')) asked.push(r.url()) })
    p.on('response', async (r) => { if (r.url().includes('&after=')) answers.push(await r.text().catch(() => '')) })
    await lose()
    for (const t of tides) await t.send('Now at ten')
    await back()
    await expect.poll(async () => { const now = await kept(p); return tides.map((t) => now![t.id]!.at(-1)) }, { timeout: 60_000 }).toEqual(tides.map(() => 'Now at ten'))
    for (const t of tides) expect((await kept(p))![t.id]).toContain('High at nine')
    expect(answers.length, 'those far from him are asked for what is new').toBeGreaterThan(0)
    expect(answers.join(), 'what it had is not sent again').not.toContain('High at nine')
    expect(asked.filter((url) => url.includes(quiet.t.id))).toEqual([])
    // What is kept is not left to grow too old to be shown.
    await p.evaluate((ms) => { const now = Date.now; Date.now = () => now() + ms }, 8 * 24 * 3_600_000)
    await lose()
    await p.waitForTimeout(1500)
    await back()
    await expect.poll(() => p.evaluate((id) => new Promise<number>((done) => {
      const open = indexedDB.open('vocorum-screens')
      open.onsuccess = () => {
        const one = open.result.transaction('screens').objectStore('screens').getAll()
        one.onsuccess = () => { open.result.close(); done(Date.now() - one.result.find((s) => s.channelId === id).at) }
      }
    }), quiet.t.id), { timeout: 60_000 }).toBeLessThan(3_600_000)
  } finally { await p.context().close() }
}, 180_000)

test.skipIf(!behaviour)('computer: what is told before the state after a gap is in does not hide what came in the gap, and what is deleted then goes', async () => {
  const pier = await thread('Pier notes', 'Swept at eight', 'Words to take back')
  for (let i = 0; i < 9; i++) await thread(`Later than the pier ${i}`, 'Something')
  const { p, lose, back } = await opened('desktop', 1), now = async () => (await kept(p))?.[pier.t.id]?.slice(-4)
  try {
    await expect.poll(async () => (await now())?.includes('Swept at eight'), { timeout: 60_000 }).toBe(true)
    await lose()
    await pier.t.send('Said in the gap')
    let held = () => {}, asked = () => {}
    const hold = new Promise<void>((done) => { held = done }), asks = new Promise<void>((done) => { asked = done })
    await back()
    await p.route('**/client/state**', async (r) => { asked(); await hold; await r.continue() })
    await asks
    await pier.t.send('Said as the line was back')
    await pier.sent[1]!.delete()
    await p.waitForTimeout(1500)
    held()
    await expect.poll(now, { timeout: 60_000 }).toEqual(['Swept at eight', 'Said in the gap', 'Said as the line was back'])
  } finally { await p.context().close() }
}, 180_000)

test.skipIf(!behaviour)('computer: what was deleted and edited while the app was away is so on the device too, though nothing new was written', async () => {
  const buoys = await thread('Buoys', 'The red one is loose', 'A word to take back', 'The green one holds')
  for (let i = 0; i < 9; i++) await thread(`Later than the buoys ${i}`, 'Something')
  const { p, lose, back } = await opened('desktop', 1), now = async () => (await kept(p))?.[buoys.t.id]?.slice(-3)
  try {
    await expect.poll(async () => (await now())?.length, { timeout: 60_000 }).toBe(3)
    await lose()
    await buoys.sent[1]!.delete()
    await buoys.sent[0]!.edit('The red one is made fast')
    await back()
    await expect.poll(async () => (await kept(p))?.[buoys.t.id]?.slice(-2), { timeout: 60_000 }).toEqual(['The red one is made fast', 'The green one holds'])
  } finally { await p.context().close() }
}, 180_000)

test.skipIf(!behaviour)('computer: that a chat was read elsewhere is no change of it, and does not hide what was deleted after a gap', async () => {
  const locks = await thread('Lock gates', 'The upper gate is shut', 'A slip of the pen', 'The lower gate is open')
  for (let i = 0; i < 9; i++) await thread(`Later than the locks ${i}`, 'Something')
  const { p, lose, back } = await opened('desktop', 1), now = async () => (await kept(p))?.[locks.t.id]
  try {
    await expect.poll(async () => (await now())?.at(-1), { timeout: 60_000 }).toBe('The lower gate is open')
    f.hub.events.send('MESSAGE_ACK', { channel_id: locks.t.id, message_id: locks.sent[2]!.id, manual: false }, { userId: f.hub.options.config.ownerUserId })
    await locks.sent[2]!.edit('The lower gate is still open')
    await p.waitForTimeout(1500)
    await putAway(p)
    await expect.poll(async () => (await now())?.at(-1)).toBe('The lower gate is still open')
    await lose()
    await locks.sent[1]!.delete()
    await back()
    await expect.poll(async () => (await now())?.slice(-2), { timeout: 60_000 }).toEqual(['The upper gate is shut', 'The lower gate is still open'])
  } finally { await p.context().close() }
}, 180_000)

test.skipIf(!behaviour)('computer: a chat that is still being read as the others are to be kept holds them up for that long only', async () => {
  const slow = await thread('Slow to come', 'Here at last'), far = await thread('Far from him', 'Kept all the same')
  for (let i = 0; i < 9; i++) await thread(`Later than the far one ${i}`, 'Something')
  const { p } = await opened('desktop', 1)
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
  const { p } = await opened('desktop', 1), asked: number[] = []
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
  const { p, lose, back } = await opened('desktop', 1), now = async () => (await kept(p))?.[mole.t.id]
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
  const { p } = await opened('desktop', 1), asked: string[] = []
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

test.skipIf(!behaviour)('a chat he may not read any more, and all of them with his sign-out, leave the device', async () => {
  const quiet = await thread('Quiet pier', 'Nobody about')
  const { p } = await opened('desktop')
  try {
    await expect.poll(async () => Boolean((await kept(p))?.[quiet.t.id]), { timeout: 40_000 }).toBe(true)
    await quiet.t.delete()
    await p.evaluate(() => window.dispatchEvent(new Event('pagehide')))
    await p.reload()
    await expect.poll(async () => (await kept(p))?.[quiet.t.id], { timeout: 40_000 }).toBeUndefined()
    await p.route('**/client/auth/status', (r) => r.fulfill({ json: { signedIn: false, device: null } }))
    await p.route('**/client/state**', (r) => r.fulfill({ status: 401, json: { error: 'Sign in' } }))
    await p.reload()
    await p.getByText('Sign in with passkey').waitFor({ timeout: 20_000 })
    await expect.poll(() => kept(p)).toBeNull()
  } finally { await p.context().close() }
}, 120_000)
