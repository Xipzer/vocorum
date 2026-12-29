// The unread chats nearest to the one he opened are read before he presses them: pressed, one stands there with its newest
// message at once, however slow the hub is, and is not asked for again.
import type { ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`the next unread threads are there before the press, ${size}`, async () => {
  const threads: ThreadChannel[] = []
  for (let i = 0; i < 8; i++) {
    const t = await f.demo.kimaki.threads.create({ name: `Berth ${i} ${size}` }) as ThreadChannel
    await t.send(`Berth ${i} is empty.`)
    threads.push(t)
  }
  const p = await f.page(size, {}, { touch: size === 'phone', ios: size === 'phone' })
  const asked: string[] = []
  let late = 0
  await p.route('**/client/channels/*/messages?*', async (r) => {
    asked.push(/channels\/(\d+)/.exec(r.request().url())![1]!)
    await new Promise((done) => setTimeout(done, late))
    await r.fallback().catch(() => {})
  })
  const row = (t: ThreadChannel) => p.locator(`.sidebar [data-nav="${t.id}"]`).first()
  const list = async () => { if (size === 'phone') { await p.getByRole('button', { name: 'Channels' }).first().tap(); await p.locator('.sidebar.open .user-panel').waitFor() } }
  const press = (t: ThreadChannel) => (size === 'phone' ? row(t).tap() : row(t).click())
  await f.go(p, `#/c/${f.demo.website.id}`)
  // All but two have something new.
  for (const i of [0, 1, 2, 4, 5, 7]) await threads[i]!.send(`A ship is at berth ${i}.`)
  await list()
  // Two he has read.
  for (const i of [3, 6]) await p.evaluate(({ id, last }) => fetch('/client/read', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ read: { [id]: last } }) }), { id: threads[i]!.id, last: threads[i]!.lastMessageId! })
  for (const i of [0, 1, 2, 4, 5, 7]) await p.locator(`.sidebar .unread[data-nav="${threads[i]!.id}"]`).first().waitFor()
  for (const i of [3, 6]) await p.locator(`.sidebar .channel:not(.unread)[data-nav="${threads[i]!.id}"]`).first().waitFor()
  const order = await p.locator('.sidebar .channel[data-nav]').evaluateAll((rows) => rows.map((r) => [r.getAttribute('data-nav'), r.classList.contains('unread')] as const))
  const of = new Set(threads.map((t) => t.id)), mine = order.filter(([id]) => of.has(id!)), at = threads[2]!
  // From here on as he finds the list when he comes back.
  asked.length = 0
  await p.reload()
  if (size === 'phone') await list()
  await row(at).waitFor()
  await press(at)
  await p.locator('.app > .chat').getByText('A ship is at berth 2.').waitFor()
  const here = mine.findIndex(([id]) => id === at.id)
  const near = mine.map(([id, unread], i) => ({ id: id!, unread, far: Math.abs(i - here) })).filter((r) => r.unread && r.far).sort((a, b) => a.far - b.far)
  await expect.poll(() => asked, { timeout: 20_000 }).toContain(near[0]!.id)
  await p.waitForTimeout(700)
  // Never one that has nothing new. (Ten seconds after a start the device reads what it keeps of every chat, last-screens.ts.)
  for (const i of [3, 6]) expect(asked).not.toContain(threads[i]!.id)
  const next = threads.find((t) => t.id === near[0]!.id)!, words = `A ship is at berth ${threads.indexOf(next)}.`
  late = 2500
  asked.length = 0
  await list()
  const from = Date.now()
  await press(next)
  await p.locator('.app > .chat').getByText(words).waitFor()
  expect(Date.now() - from).toBeLessThan(1500)
  expect(asked).not.toContain(next.id)
  // Opened, it is one the device keeps, as any other: nothing changes in it that would have it kept.
  await expect.poll(() => p.evaluate((id) => new Promise<boolean>((done) => {
    const open = indexedDB.open('vocorum-messages')
    open.onsuccess = () => {
      const all = open.result.transaction('pages').objectStore('pages').getAllKeys()
      all.onsuccess = () => { open.result.close(); done(all.result.some((key) => String(key).endsWith(`:${id}`))) }
    }
  }), next.id), { timeout: 8000 }).toBe(true)
  // What is said in it from then on arrives as in any chat.
  await next.send('The ship has left.')
  await p.locator('.app > .chat').getByText('The ship has left.').waitFor()
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('while the hub is away nothing asks for its return', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  await p.addInitScript(() => {
    const w = window as unknown as { fired: Record<number, number> }, set = window.setTimeout
    w.fired = {}
    window.setTimeout = ((run: () => void, ms = 0, ...rest: []) => set(() => { w.fired[ms] = (w.fired[ms] ?? 0) + 1; run() }, ms, ...rest)) as typeof window.setTimeout
  })
  // The chat's own page never comes: it does not settle.
  await p.route('**/client/channels/*/messages?*', (r) => r.abort())
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.waitForTimeout(1500)
  await p.evaluate(() => { (window as unknown as { fired: object }).fired = {} })
  await p.waitForTimeout(3000)
  const fired = await p.evaluate(() => (window as unknown as { fired: Record<string, number> }).fired)
  // Only the short ones: tries again further apart are others'.
  expect(Object.entries(fired).reduce((sum, [ms, n]) => sum + (Number(ms) <= 500 ? n : 0), 0), JSON.stringify(fired)).toBeLessThan(10)
  await p.context().close()
}, 40_000)

// He goes from one unread chat to the next as he comes back to the app. Only a hub that has just come up is left alone.
test.skipIf(!behaviour)('the first chats after a start are read at once, but not from a hub that has just come up', async () => {
  const threads: ThreadChannel[] = []
  for (let i = 0; i < 4; i++) {
    const t = await f.demo.kimaki.threads.create({ name: `Pier ${i}` }) as ThreadChannel
    await t.send(`Pier ${i} is closed.`)
    threads.push(t)
  }
  const mine = new Set(threads.map((t) => t.id))
  const uptime = vi.spyOn(process, 'uptime')
  for (const [up, early] of [[3600, true], [1, false]] as const) {
    uptime.mockReturnValue(up)
    const p = await f.page('desktop'), read: number[] = []
    let from = Infinity
    p.on('request', (r) => { const id = /channels\/(\d+)\/messages\?/.exec(r.url())?.[1]; if (id && mine.has(id) && id !== threads[1]!.id) read.push(Date.now() - from) })
    await f.go(p, `#/c/${threads[1]!.id}`)
    from = Date.now()
    await p.locator('.app > .chat').getByText('Pier 1 is closed.').waitFor()
    if (early) await expect.poll(() => read.length, { timeout: 8000 }).toBeGreaterThan(0)
    else {
      await p.waitForTimeout(6000)
      expect(read).toEqual([])
      await expect.poll(() => read.length, { timeout: 15_000 }).toBeGreaterThan(0)
    }
    await p.context().close()
  }
  uptime.mockRestore()
}, 90_000)
