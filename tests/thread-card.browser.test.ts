// The card under a message that started a thread, as Discord's: after its last writer, that
// message's own words, then how long ago (Discord: "Desk  main · 7m 16s · 28%  4m ago").
// The hub gives each thread's newest message as it gives a DM's (state threads[].last_message);
// a new message in the thread replaces the words at once, and deleting it brings back the one before.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)('the thread card shows its newest message\'s words after the writer, and a new message replaces them', async () => {
  const p = await f.page({ width: 1600, height: 1000 })
  try {
    const before = await f.demo.thread.send('master · 2m 30s · 12% · claude-opus-5-5')
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const card = p.locator('.thread-card').first()
    await card.waitFor()
    await expect.poll(() => card.locator('.thread-card-last').textContent()).toBe('master · 2m 30s · 12% · claude-opus-5-5')
    // In Discord's order: the writer, the words, the time.
    const order = await card.locator('.thread-card-meta > *').evaluateAll((all) => all.map((e) => e.className))
    expect(order.indexOf('thread-card-author')).toBeLessThan(order.indexOf('thread-card-last'))
    expect(order.indexOf('thread-card-last')).toBeLessThan(order.findIndex((c) => c.includes('muted')))
    const done = await f.demo.thread.send('All done, tests pass')
    await expect.poll(() => card.locator('.thread-card-last').textContent()).toBe('All done, tests pass')
    // The newest deleted: the one before it, as the hub says with the deletion.
    await done.delete()
    await expect.poll(() => card.locator('.thread-card-last').textContent()).toBe(before.content)
  } finally {
    await p.context().close()
  }
}, 60_000)
