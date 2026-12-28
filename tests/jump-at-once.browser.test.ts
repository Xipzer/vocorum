// A link to a message opens its chat at that message. The chat stood elsewhere for its first 50 ms, three or four
// frames, because the jump waited on a timer.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold, chat = '', target = ''
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Harbour log' })
  chat = t.id
  for (let i = 0; i < 40; i++) { const m = await t.send(`Entry ${i}\n${'The tide turned at noon. '.repeat(8)}`); if (i === 12) target = m.id }
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const [name, size, opts] of [['computer', 'desktop', {}], ['phone app', 'phone', { ios: true, touch: true }]] as const) for (const motion of [undefined, true] as const) test.skipIf(!ready)(`${name}: a chat opened at a message shows no other place first${motion ? ', nor on its way' : ''}`, async () => {
  const p = await f.page(size, {}, { ...opts, motion })
  try {
    await f.go(p, `#/c/${chat}`)
    await p.locator('.message').last().waitFor()
    await p.evaluate(hash => { location.hash = hash }, `#/c/${f.demo.kimaki.id}`)
    await p.locator(`#m-${target}`).waitFor({ state: 'detached' })
    await p.waitForTimeout(500)
    const seen = await p.evaluate(([chat, id]) => new Promise<{ at: number; top: number; rows: number }[]>((done) => {
      const from = performance.now(), out: { at: number; top: number; rows: number }[] = []
      const look = () => {
        const row = document.getElementById(`m-${id}`), box = row?.closest('.chat-history')
        if (row && box) out.push({ at: Math.round(performance.now() - from), top: Math.round(row.getBoundingClientRect().top - box.getBoundingClientRect().top), rows: box.querySelectorAll('.message').length })
        if (performance.now() - from < 1500) requestAnimationFrame(look); else done(out)
      }
      requestAnimationFrame(look)
      location.hash = `#/c/${chat}/${id}`
    }), [chat, target])
    expect(seen.length).toBeGreaterThan(3)
    expect(seen.filter((s) => Math.abs(s.top - seen.at(-1)!.top) > 40), JSON.stringify(seen.slice(0, 8))).toHaveLength(0)
    // What he sees first is drawn first, and the rest of the chat behind it.
    expect(seen[0]!.rows).toBeLessThan(36)
    await expect.poll(() => p.locator('.app > .chat .chat-history .message').count()).toBe(40)
    expect(Math.abs(await p.evaluate((id) => { const row = document.getElementById(`m-${id}`)!; return row.getBoundingClientRect().top - row.closest('.chat-history')!.getBoundingClientRect().top }, target) - seen.at(-1)!.top)).toBeLessThan(2)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('phone app: so does the chat under the list, as it comes out at a message', async () => {
  const p = await f.page('phone', {}, { ios: true, touch: true, motion: true })
  try {
    await f.go(p, `#/c/${chat}`)
    await p.locator('.message').last().waitFor()
    await p.waitForTimeout(800)
    await p.locator('.chat-header .menu').first().tap()
    await p.locator('.sidebar.open').waitFor()
    await p.waitForTimeout(900)
    const tops = await p.evaluate(([chat, id]) => new Promise<number[]>((done) => {
      const from = performance.now(), out: number[] = []
      const look = () => {
        const row = document.querySelector(`.app > .chat #m-${id}`), box = row?.closest('.chat-history')
        if (row && box && !box.closest('[data-covered]')) out.push(Math.round(row.getBoundingClientRect().top - box.getBoundingClientRect().top))
        if (performance.now() - from < 1500) requestAnimationFrame(look); else done(out)
      }
      requestAnimationFrame(look)
      location.hash = `#/c/${chat}/${id}`
    }), [chat, target])
    expect(tops.length).toBeGreaterThan(3)
    expect(tops.filter((top) => Math.abs(top - tops.at(-1)!) > 40), String(tops)).toHaveLength(0)
  } finally { await p.context().close() }
}, 60_000)
