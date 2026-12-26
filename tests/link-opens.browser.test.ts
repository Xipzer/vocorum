// A link into a chat not opened yet opens it at the message: the outlines stand until the message is there, and it
// stands where it is to stand in the first frame that shows any. The newest page came first, and he was taken from the
// chat's end to the message under his eyes.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const others: string[] = []
beforeAll(async () => {
  if (!ready) return
  f = await startFold({ motion: true })
  for (let i = 0; i < 42; i++) {
    const c = await f.demo.kimaki.threads.create({ name: `Row ${i}` })
    await c.send(`Post ${i}.`)
    others.push(c.id)
  }
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

async function chat(name: string) {
  const c = await f.demo.website.threads.create({ name }), ids: string[] = []
  for (let i = 0; i < 120; i++) ids.push((await c.send(i % 5 ? `Bin ${i}` : 'A paragraph of words that wraps across lines and lines. '.repeat(4))).id)
  return { id: c.id, ids }
}
/** Each different picture of the list: its first row in view, and where that stands. */
const watch = (p: Page) => p.evaluate(() => {
  const w = window as unknown as { seen: string[] }
  w.seen = []
  const look = () => {
    const list = document.querySelector('.app > .chat .chat-history'), top = list?.getBoundingClientRect().top ?? 0
    const row = list && [...list.querySelectorAll('.message')].find((m) => m.getBoundingClientRect().bottom > top + 1)
    const now = row ? `${row.id} ${Math.round(row.getBoundingClientRect().top - top)}` : ''
    if (now && w.seen.at(-1) !== now) w.seen.push(now)
    requestAnimationFrame(look)
  }
  look()
})
const seen = (p: Page) => p.evaluate(() => (window as unknown as { seen: string[] }).seen)

for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!ready)(`the message is there first, and nothing glides (${size})`, async () => {
    const c = await chat(`Compost ${size}`), p = await f.page(size, {}, size === 'phone' ? { touch: true, ios: true } : {})
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.chat-header').waitFor()
      // The newest page is there well before the message's stretch.
      await p.route(`**/client/channels/${c.id}/messages?*`, async (r) => {
        const ask = new URL(r.request().url()).searchParams
        await new Promise((ok) => setTimeout(ok, ask.has('before') || ask.has('after') ? 900 : 200))
        await r.continue().catch(() => {})
      })
      await p.evaluate((h) => { location.hash = h }, `#/c/${c.id}/${c.ids[15]}`)
      await p.locator(`#m-${c.ids[15]}`).waitFor({ state: 'detached' })
      await watch(p)
      await p.locator(`#m-${c.ids[15]}.highlight`).waitFor()
      await p.waitForTimeout(900)
      const frames = (await seen(p)).filter((s) => c.ids.some((id) => s.startsWith(`m-${id} `)))
      expect(frames).toHaveLength(1)
      const at = await p.locator(`#m-${c.ids[15]}`).evaluate((el) => { const l = el.closest('.chat-history')!.getBoundingClientRect(), r = el.getBoundingClientRect(); return r.top >= l.top - 1 && r.bottom <= l.bottom })
      expect(at, 'in view').toBe(true)
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!ready)('a message that cannot be had leaves him at the chat\'s newest, told why', async () => {
  const c = await chat('Compost refused'), p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.route(`**/client/channels/${c.id}/messages?*`, async (r) => {
      const ask = new URL(r.request().url()).searchParams
      if (ask.has('before') || ask.has('after')) return r.fulfill({ status: 500, body: 'Unavailable' })
      await r.continue()
    })
    await p.evaluate((h) => { location.hash = h }, `#/c/${c.id}/${c.ids[15]}`)
    await p.getByText('Could not load that message. Try again.').waitFor()
    await p.locator(`#m-${c.ids.at(-1)}`).waitFor()
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!ready)(`a chat let go of since he read further up in it opens at his place (${size})`, async () => {
    const c = await chat(`Hedge ${size}`), p = await f.page(size, {}, size === 'phone' ? { touch: true, ios: true } : {})
    try {
      const go = (h: string) => p.evaluate((h) => { location.hash = h }, h)
      const place = () => p.evaluate(() => {
        const list = document.querySelector('.app > .chat .chat-history')!, top = list.getBoundingClientRect().top
        const row = [...list.querySelectorAll('.message')].find((m) => m.getBoundingClientRect().top >= top)!
        return [row.id, Math.round(row.getBoundingClientRect().top - top)]
      })
      await f.go(p, `#/c/${c.id}/${c.ids[20]}`)
      await p.locator(`#m-${c.ids[20]}.highlight`).waitFor()
      await p.waitForTimeout(1200)
      const was = await place()
      for (const id of others) {
        await go(`#/c/${id}`)
        await p.locator(`.app > .chat .message:has-text("Post ${others.indexOf(id)}.")`).waitFor()
      }
      const asked: string[] = []
      await p.route(`**/client/channels/${c.id}/messages?*`, async (r) => {
        const ask = new URL(r.request().url()).searchParams
        asked.push([...ask.keys()].filter((k) => k !== 'limit').join() || 'newest')
        await new Promise((ok) => setTimeout(ok, asked.at(-1) === 'newest' ? 200 : 600))
        await r.continue().catch(() => {})
      })
      await watch(p)
      await go(`#/c/${c.id}`)
      await p.locator(`#m-${c.ids[20]}`).waitFor()
      await p.waitForTimeout(1200)
      expect(await place()).toEqual(was)
      expect((await seen(p)).filter((s) => c.ids.some((id) => s.startsWith(`m-${id} `)))).toHaveLength(1)
      expect(asked.slice(0, 3).sort()).toEqual(['after', 'before', 'newest'])
    } finally { await p.context().close() }
  }, 120_000)
