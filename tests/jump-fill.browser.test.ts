// All messages and requests belong to an isolated demo hub. A page of
// fifty messages can become only three rows when consecutive steps fold.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { await f?.stop() })

const lines = (n: number, label: string) => Array.from({ length: n }, (_, i) => `${label} section ${i}`).join('\n')
const size = { width: 2560, height: 1438 }

test.skipIf(!behaviour)('Jump to present fills a tall window when the newest page folds into a few rows', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Field survey' })
  const other = await f.demo.kimaki.threads.create({ name: 'Archive' })
  const away = await other.send('Other room')
  const ids: string[] = []
  const send = async (text: string) => { ids.push((await thread.send(text)).id) }
  for (let i = 0; i < 50; i++) await send(lines(4, `Notebook ${i}`))
  const p = await f.page(size, {}, { windows: true })
  const initial = Promise.withResolvers<void>(), page = Promise.withResolvers<void>()
  const read = async () => (await f.hub.store.readState(f.owner))[thread.id]
  const pane = p.locator('.app > .chat .chat-history')
  const row = (i: number) => pane.locator(`#m-${ids.at(i)}`)
  const go = (id: string) => p.evaluate(id => { location.hash = `#/c/${id}` }, id)
  const requests: string[] = []
  const measure = () => pane.evaluate((el, id) => {
    const view = el.getBoundingClientRect()
    const inset = (r: Element | null) => r ? Math.round(r.getBoundingClientRect().top - view.top) : null
    const last = el.querySelector(`#m-${id}`)
    const rows = [...el.querySelectorAll<HTMLElement>('[id^="m-"]')]
    const shown = rows.filter(r => { const b = r.getBoundingClientRect(); return b.bottom > view.top && b.top < view.bottom && b.height })
    return { height: el.clientHeight, range: el.scrollHeight - el.clientHeight, top: el.scrollTop,
      gap: el.scrollHeight - el.clientHeight - el.scrollTop, start: inset(el.firstElementChild),
      day: inset(el.querySelector('.day-divider')), first: inset(shown[0] ?? null), last: inset(last),
      margin: parseFloat(getComputedStyle(el.firstElementChild!).marginTop),
      rows: rows.length, visible: shown.length, steps: el.querySelectorAll('.steps').length,
      pending: el.querySelectorAll('.history-skeleton').length, holes: el.querySelectorAll('.history-gap').length,
      edge: !!el.querySelector('.history-edge.quiet'), jump: !!document.querySelector('.present-bar') }
  }, ids.at(-1)!)
  try {
    await f.go(p, `#/c/${thread.id}`)
    await row(49).waitFor()
    await expect.poll(read, { timeout: 15_000 }).toBe(ids[49])
    await expect.poll(() => p.evaluate(() => new Promise<number>(resolve => {
      const req = indexedDB.open('vocorum-messages')
      req.onsuccess = () => {
        const db = req.result
        if (!db.objectStoreNames.contains('pages')) { db.close(); resolve(0); return }
        const count = db.transaction('pages').objectStore('pages').count()
        count.onsuccess = () => { db.close(); resolve(count.result) }
      }
    })), { timeout: 10_000 }).toBeGreaterThan(0)
    await go(other.id)
    await pane.locator(`#m-${away.id}`).waitFor()
    await p.goto('about:blank')
    // More than the newest page and what comes with it hold: a hole above the newest.
    for (let i = 0; i < 150; i++) await send(lines(3, `Record ${i}`))
    for (let i = 0; i < 48; i++) await send(`-# ┣ shell _check ${i}_`)
    await send(lines(18, 'North'))
    await send(lines(18, 'South'))
    await p.route(u => u.pathname === `/client/channels/${thread.id}/messages`, async route => {
      const q = new URL(route.request().url()).searchParams
      const key = q.has('before') ? 'before' : q.has('after') ? 'after' : 'latest'
      requests.push(key === 'latest' ? key : `${key}:${ids.indexOf(q.get(key)!)}`)
      await (key === 'latest' ? initial : page).promise
      await route.continue()
    })
    await f.go(p, `#/c/${other.id}`)
    await go(thread.id)
    await row(49).waitFor()
    await expect.poll(() => requests.includes('latest')).toBe(true)
    // The rows out of sight are drawn a moment later.
    await expect.poll(async () => (await measure()).rows).toBe(50)
    const kept = await measure()
    initial.resolve()
    await row(-1).waitFor({ state: 'attached' })
    await pane.locator('.history-gap').first().waitFor({ state: 'attached' })
    const jump = p.locator('.present-bar button')
    await jump.waitFor()
    const before = await measure()
    await jump.click()
    await jump.waitFor({ state: 'detached' })
    const held = await measure()
    const sent = requests.slice()
    page.resolve()
    await p.waitForTimeout(1200)
    const settled = await measure()
    const automatic = requests.slice()
    const loaded = await row(-51).count()
    const acknowledged = (await read()) === ids.at(-1)
    await pane.hover()
    await p.mouse.wheel(0, -120)
    await expect.poll(() => row(-51).count()).toBe(1)
    await p.waitForTimeout(400)
    const up = await measure()
    console.log('FILLJUMP', JSON.stringify({ engine, kept, before, held, sent, settled, automatic, loaded, acknowledged, up, requests }))
    expect(kept.rows).toBe(50)
    expect(before.holes).toBe(1)
    expect.soft(loaded, 'recent history arrives without input').toBe(1)
    expect.soft(settled.margin, 'no empty band above the date').toBeLessThanOrEqual(1)
    expect.soft(settled.range).toBeGreaterThan(0)
    expect(settled.gap).toBeLessThanOrEqual(1)
    expect(settled.jump).toBe(false)
    expect(settled.last).not.toBeNull()
    expect(settled.pending).toBe(0)
    expect(settled.holes).toBe(0)
  } finally {
    initial.resolve()
    page.resolve()
    await p.context().close()
  }
}, 120_000)
