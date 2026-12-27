// After Jump to present the reader is at the newest message. Reloading the app opens the
// chat from the page this device kept: that page has to be the one he was reading, so the
// reload opens at the newest, not at the older page the device had before the Jump.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { await f?.stop() })

// The device keeps the chat's page before the test leaves it, or there is no saved page to draw.
const kept = (p: import('playwright-core').Page) => expect.poll(() => p.evaluate(() => new Promise<number>(resolve => {
  const req = indexedDB.open('vocorum-messages')
  req.onsuccess = () => {
    const db = req.result
    if (!db.objectStoreNames.contains('pages')) { db.close(); resolve(0); return }
    const count = db.transaction('pages').objectStore('pages').count()
    count.onsuccess = () => { db.close(); resolve(count.result) }
  }
})), { timeout: 10_000 }).toBeGreaterThan(0)

// The list has come to rest: a jump glides, and what is in place already leaves nothing to wait for but that.
const still = (pane: import('playwright-core').Locator) => pane.evaluate(async (el) => {
  for (let at = -1, since = performance.now(); performance.now() - since < 300;) {
    if (el.scrollTop !== at) { at = el.scrollTop; since = performance.now() }
    await new Promise(requestAnimationFrame)
  }
})

const lines = (n: number, label: string) => Array.from({ length: n }, (_, i) => `${label} section ${i}`).join('\n')

test.skipIf(!behaviour).each(['settled', 'soon'])('after Jump to present, a reload %s after it opens at the newest', async (when) => {
  const room = await f.demo.kimaki.threads.create({ name: `Survey reload ${when}` })
  const other = await f.demo.kimaki.threads.create({ name: `Archive ${when}` })
  const away = await other.send(`Other room ${when}`)
  const ids: string[] = []
  const send = async (text: string) => { ids.push((await room.send(text)).id) }
  for (let i = 0; i < 50; i++) await send(lines(4, `Notebook ${i}`))
  const p = await f.page({ width: 2560, height: 1438 }, {}, { windows: true })
  const gate = Promise.withResolvers<void>(), first = Promise.withResolvers<void>()
  const pane = p.locator('.app > .chat .chat-history')
  const row = (i: number) => pane.locator(`#m-${ids.at(i)}`)
  const go = (id: string) => p.evaluate(id => { location.hash = `#/c/${id}` }, id)
  const requests: string[] = []
  const position = () => pane.evaluate(el => ({
    height: el.clientHeight, range: el.scrollHeight - el.clientHeight, gap: el.scrollHeight - el.clientHeight - el.scrollTop,
    empty: parseFloat(getComputedStyle(el.firstElementChild!).marginTop),
    // Outlines within the reach they are asked for at: one further up waits until he comes near.
    rows: el.querySelectorAll('[id^="m-"]').length, pending: [...el.querySelectorAll('.history-skeleton')].filter(o => o.getBoundingClientRect().bottom > el.getBoundingClientRect().top - 2 * el.clientHeight).length,
  }))
  const settle = async () => {
    await expect.poll(async () => (await position()).pending, { timeout: 15_000 }).toBe(0)
    await still(pane)
    return position()
  }
  try {
    await f.go(p, `#/c/${room.id}`)
    await row(49).waitFor()
    await expect.poll(async () => (await f.hub.store.readState(f.owner))[room.id], { timeout: 15_000 }).toBe(ids[49])
    await kept(p)
    await go(other.id)
    await pane.locator(`#m-${away.id}`).waitFor()
    await p.goto('about:blank')
    // More than the newest page and what comes with it hold: a hole above the newest.
    for (let i = 0; i < 150; i++) await send(lines(3, `Record ${i}`))
    for (let i = 0; i < 48; i++) await send(`-# ┣ shell _check ${i}_`)
    await send(lines(18, 'North'))
    await send(lines(18, 'South'))
    await p.route(u => u.pathname === `/client/channels/${room.id}/messages`, async route => {
      const q = new URL(route.request().url()).searchParams
      const key = q.has('before') ? 'before' : q.has('after') ? 'after' : 'latest'
      requests.push(key === 'latest' ? key : `${key}:${ids.indexOf(q.get(key)!)}`)
      // The saved page is drawn first, as when the hub is a moment away.
      if (key === 'latest') await first.promise
      if (key === 'after') await gate.promise
      await route.fallback()
    })
    await f.go(p, `#/c/${other.id}`)
    await go(room.id)
    await row(49).waitFor()
    await expect.poll(() => requests.includes('latest')).toBe(true)
    first.resolve()
    await row(-1).waitFor({ state: 'attached' })
    const jump = p.locator('.present-bar button')
    await jump.waitFor()
    await jump.click()
    gate.resolve()
    const jumped = await settle()
    // The newest message the device has kept for this chat.
    const keptLast = () => p.evaluate((channel) => new Promise<string | null>(resolve => {
      const req = indexedDB.open('vocorum-messages')
      req.onsuccess = () => {
        const db = req.result
        const all = db.transaction('pages').objectStore('pages').getAll()
        all.onsuccess = () => {
          db.close()
          const page = (all.result as Array<{ messages?: Array<{ id: string; channel_id: string }> }>)
            .find(e => e.messages?.some(m => m.channel_id === channel))
          resolve(page?.messages?.at(-1)?.id ?? null)
        }
      }
    }), room.id)
    let saved = 'unknown'
    if (when === 'settled') {
      const deadline = Date.now() + 6000
      while (Date.now() < deadline && (await keptLast()) !== ids.at(-1)) await p.waitForTimeout(250)
      saved = (await keptLast()) === ids.at(-1) ? 'newest' : `index ${ids.indexOf((await keptLast()) ?? '')}`
    }
    const warm = jumped
    await p.reload()
    await row(-1).waitFor()
    const reopened = await settle()
    console.log('RELOAD', JSON.stringify({ engine, when, saved, jumped, reopened, requests }))
    if (when === 'settled') expect.soft(saved, 'the device kept the page he was reading').toBe('newest')
    for (const [name, at] of Object.entries({ jumped, warm, reopened })) {
      expect.soft(at.empty, `${name}: no empty band`).toBeLessThanOrEqual(1)
      expect.soft(at.range, `${name}: history to scroll into`).toBeGreaterThanOrEqual(at.height / 2)
      expect.soft(at.gap, `${name}: at the newest`).toBeLessThanOrEqual(1)
    }
  } finally {
    first.resolve()
    gate.resolve()
    await p.context().close()
  }
}, 120_000)

// The history edge's button after Jump: the page it asks for lands above, and the newest
// message stays where it was. Clicked from script, as a keyboard would, so nothing scrolls first.
