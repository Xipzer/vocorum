// The place he has in a list on a computer, over an answer that comes late: the connection goes and comes back with every
// list's own answer held, a new entry comes in, and then the answers arrive. In Threads the rows stand in a box without a
// place of its own (display: contents), and the list held on to what comes after it: a new thread moved him by its height.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
let n = 0
// Due by its number, not by how fast this computer adds: a new one stands over all others, never between two he sees.
const due = Date.now() + 3_600_000
const words = (i: number) => `Entry ${i} for the list, with https://example.com/page-${i}`
async function add() {
  const i = n++
  const m = await f.demo.kimaki.send(`<@${f.owner}> ${words(i)}`)
  await m.pin()
  await owner.json(`/client/bookmarks/${m.channelId}/${m.id}`, { method: 'PUT' })
  await owner.json('/client/schedules', { method: 'POST', json: { kind: 'reminder', channel_id: m.channelId, message_id: m.id, at: due - i * 1000 } })
  await f.demo.kimaki.threads.create({ name: `Thread ${i} of the list` }).then((t) => t.send(`<@${f.owner}> inside ${i}`))
}
let owner: Awaited<ReturnType<typeof pairedDevice>>
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  owner = await pairedDevice(f.hub, 'the other device')
  for (let i = 0; i < 26; i++) await add()
  await f.hub.events.flush(); await f.hub.search.flush()
}, 120_000)
afterAll(async () => { await f?.stop() })

const inbox = (tab: string) => async (p: Page) => {
  await p.locator('.user-panel .inbox-button').click()
  await p.locator('.inbox-panel').getByRole('tab', { name: new RegExp(`^${tab}`) }).click()
}
const LISTS: Array<[string, (p: Page) => Promise<unknown>, string]> = [
  ...['For you', 'Mentions', 'Bookmarks', 'Reminders'].map((t): [string, (p: Page) => Promise<unknown>, string] => [t, inbox(t), '.inbox-panel']),
  ['Pins', (p) => p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Pinned Messages' }).click(), '.side-panel'],
  ['Threads', (p) => p.locator('.app > .chat .chat-header').getByRole('button', { name: /^Threads/ }).click(), '.side-panel'],
]
for (const [name, open, panel] of LISTS) test.skipIf(!behaviour)(`a computer: ${name} keeps his place when its answer comes late, after a lost connection`, async () => {
  const p = await f.page('desktop')
  const go: Array<() => void> = []
  let holding = false
  try {
    await p.route(/\/client\/(inbox|overview|bookmarks|schedules|mentions|unreads|search|channels\/[^/]+\/(pins|threads))/, async (r) => { if (holding && r.request().method() === 'GET') await new Promise<void>((done) => go.push(done)); await r.fallback().catch(() => {}) })
    const hub = await hubGap(f, p)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.app > .chat .message').first().waitFor()
    await open(p)
    const body = p.locator(`${panel} .panel-body`).first()
    await expect.poll(() => body.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(300)
    await p.waitForTimeout(600)
    await body.hover()
    await p.mouse.wheel(0, 260)
    await p.waitForTimeout(700)
    const read = () => body.evaluate((el) => {
      const v = el.getBoundingClientRect().top, rows: Record<string, number> = {}
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      for (let text = walk.nextNode(); text; text = walk.nextNode()) {
        const key = /(Entry|Thread|inside) \d+/.exec(text.textContent!)?.[0]
        if (!key || key in rows) continue
        const range = document.createRange()
        range.selectNode(text)
        const y = Math.round(range.getBoundingClientRect().top - v)
        if (y > 0 && y < 400) rows[key] = y
      }
      return { top: el.scrollTop, rows }
    })
    const was = await read()
    expect(was.top).toBeGreaterThan(100)
    await hub.away()
    await p.locator('.offline-notice').first().waitFor({ state: 'attached' })
    const away = await read()
    await add()
    await f.hub.events.flush(); await f.hub.search.flush()
    holding = true
    await hub.back()
    await p.locator('.offline-notice').first().waitFor({ state: 'detached' })
    await p.waitForTimeout(1500)
    const held = await read()
    holding = false
    for (const g of go.splice(0)) g()
    await p.waitForTimeout(1500)
    const then = await read()
    // The first rows he sees: one that comes in between two in view puts those below it further down.
    const moved = (a: typeof was) => Object.entries(was.rows).sort((a, b) => a[1] - b[1]).slice(0, 3).filter(([k]) => k in a.rows).map(([k, y]) => a.rows[k]! - (y as number))
    for (const [when, r] of Object.entries({ away, held, then })) { expect.soft(moved(r).length, when).toBeGreaterThan(0); expect.soft(moved(r).filter((d) => Math.abs(d) > 1), when).toEqual([]) }
  } finally { holding = false; for (const g of go.splice(0)) g(); await p.context().close() }
}, 60_000)
