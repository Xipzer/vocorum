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

test.skipIf(!behaviour)('thread card age advances while idle and catches up on return', async () => {
  const p = await f.page('desktop')
  try {
    const item = await f.demo.thread.send('Check the time')
    await p.clock.install({ time: new Date(item.createdTimestamp + 30_000) })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const age = p.locator(`.thread-card[href="#/c/${f.demo.thread.id}"] .thread-card-meta .muted`).first()
    expect(await age.innerText()).toBe('just now')
    await p.clock.fastForward(35_000)
    await expect.poll(() => age.innerText()).toBe('1m ago')
    await p.clock.setSystemTime(new Date(item.createdTimestamp + 8 * 3_600_000))
    await p.evaluate(() => window.dispatchEvent(new Event('pageshow')))
    await expect.poll(() => age.innerText()).toBe('8h ago')
  } finally { await p.context().close() }
}, 30_000)

for (const [name, size] of [['desktop', { width: 1600, height: 1000 }], ['phone', { width: 390, height: 844 }]] as const) {
  test.skipIf(!behaviour)(`thread preview on ${name} keeps the writer visible and spoilers hidden`, async () => {
    const phone = name === 'phone'
    const p = await f.page(size, {}, { touch: phone, ios: phone })
    try {
      const item = await f.demo.thread.send('**Ready** ||hidden words||')
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const card = p.locator(`.thread-card[href="#/c/${f.demo.thread.id}"]`).first()
      const words = card.locator('.thread-card-last')
      await words.waitFor()
      expect.soft(await words.textContent()).toBe('Ready Spoiler')
      await item.edit('A long update: ' + 'archive'.repeat(35))
      await expect.poll(() => words.textContent()).toContain('A long update:')
      const geometry = await card.evaluate(el => {
        const writer = el.querySelector('.thread-card-author > :last-child')!
        const last = el.querySelector('.thread-card-last')!
        const age = el.querySelector('.thread-card-meta .muted')!
        return {
          clipped: writer.scrollWidth - writer.clientWidth,
          gap: last.getBoundingClientRect().left - writer.getBoundingClientRect().right,
          visible: last.clientWidth > 0 && last.clientWidth < last.scrollWidth,
          fits: age.getBoundingClientRect().right <= el.getBoundingClientRect().right,
        }
      })
      expect.soft(geometry.clipped).toBeLessThanOrEqual(1)
      expect.soft(geometry.gap).toBeGreaterThan(0)
      expect.soft(geometry.visible && geometry.fits).toBe(true)
      if (phone) {
        await p.setViewportSize({ width: 320, height: 640 })
        // Even at the narrowest width, leave room for at least an ellipsis.
        await expect.poll(() => words.evaluate(el => el.clientWidth >= parseFloat(getComputedStyle(el).fontSize))).toBe(true)
      }
      await item.edit('-# *Progress · 7m 16s · 28%*')
      await expect.poll(() => words.textContent()).toContain('Progress')
      expect.soft(await words.textContent()).toBe('Progress · 7m 16s · 28%')
      expect.soft(await words.locator('em').count()).toBe(1)
      await item.edit('**Done** ||hidden again|| [guide](https://example.org/)')
      await expect.poll(() => words.textContent()).toContain('Done')
      expect(await words.textContent()).toBe('Done Spoiler guide')
      expect(await card.locator('button, a').count()).toBe(0)
    } finally { await p.context().close() }
  }, 30_000)
}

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
