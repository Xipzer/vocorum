// Search across delayed results, as one person would meet them: an answer that arrives after the
// query changed or after access was lost, Back pressed while a result's jump is still loading, and
// a hit whose channel was hidden after it was listed. A late answer is never authority.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
let hidden = new Set<string>()
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const view = f.hub.access.view.bind(f.hub.access)
  vi.spyOn(f.hub.access, 'view').mockImplementation(async user => {
    const before = await view(user)
    if (user !== f.owner || !hidden.size) return before
    const channels = new Map(before.channels), listed = new Map(before.listed)
    for (const id of hidden) { channels.delete(id); listed.delete(id) }
    return { ...before, channels, listed }
  })
}, 25_000)
afterAll(async () => { vi.restoreAllMocks(); await f?.stop() })

async function access(p: Page, id: string, visible: boolean) {
  if (visible) hidden.delete(id)
  else hidden.add(id)
  const reply = p.waitForResponse(r => new URL(r.url()).pathname === '/client/state')
  const guildId = f.demo.website.guildId
  f.hub.events.send('ACCESS_CHANGED', { guild_id: guildId }, { guildId })
  await reply
  await p.waitForTimeout(250)
}

const layouts = [['desktop', {}], ['phone', { ios: true }]] as const
async function open(kind: 'desktop' | 'phone', app: object) {
  const p = await f.page(kind, {}, app)
  if (engine === 'webkit') await pairedEvents(f, p)
  return p
}
const search = async (p: Page, q: string) => {
  const field = p.locator('.search-page-field input')
  if (!await field.count()) await p.keyboard.press('Control+Shift+F')
  await field.fill(q)
  return field
}

for (const [kind, app] of layouts) test.skipIf(!ready)(`${kind}: a search answer that arrives after the query changed is dropped`, async () => {
  const word = `Quince${kind}`
  const old = await f.demo.website.send(`${word} old`), fresh = await f.demo.website.send(`Medlar${kind} new`)
  await f.hub.search.flush()
  const p = await open(kind, app)
  let release!: () => void
  const held = new Promise<void>(r => { release = r })
  try {
    let paused = false
    await p.route('**/client/search?*', async route => {
      if (new URL(route.request().url()).searchParams.get('q') !== word) return route.fallback()
      paused = true
      await held
      await route.fallback()
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const field = await search(p, word)
    await expect.poll(() => paused).toBe(true)
    await field.fill(`Medlar${kind}`)
    await p.locator(`[data-result="${fresh.id}"]`).waitFor()
    release()
    await p.waitForTimeout(800)
    expect(await p.locator(`[data-result="${old.id}"]`).count()).toBe(0)
    expect(await p.locator(`[data-result="${fresh.id}"]`).count()).toBe(1)
  } finally { release(); await p.context().close() }
}, 40_000)

for (const [kind, app] of layouts) test.skipIf(!ready)(`${kind}: a search answer that arrives after access was lost lists nothing from that channel`, async () => {
  const thread = await f.demo.website.threads.create({ name: `Closed plot ${kind}` })
  const word = `Sorrel${kind}`
  const gone = await thread.send(`${word} behind the door`), open2 = await f.demo.kimaki.send(`${word} in the open`)
  await f.hub.search.flush()
  const p = await open(kind, app)
  let release!: () => void
  const held = new Promise<void>(r => { release = r })
  hidden = new Set()
  try {
    let paused = 0
    await p.route('**/client/search?*', async route => {
      if (new URL(route.request().url()).searchParams.get('q') !== word || paused++) return route.fallback()
      await held
      await route.fallback()
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await search(p, word)
    await expect.poll(() => paused).toBe(1)
    await access(p, thread.id, false)
    release()
    await p.locator(`[data-result="${open2.id}"]`).waitFor()
    await p.waitForTimeout(400)
    expect(await p.locator(`[data-result="${gone.id}"]`).count()).toBe(0)
  } finally { release(); hidden = new Set(); await p.context().close() }
}, 40_000)

for (const [kind, app] of layouts) test.skipIf(!ready)(`${kind}: Back while a result's jump is loading stays where Back went`, async () => {
  const thread = await f.demo.website.threads.create({ name: `Long walk ${kind}` })
  const word = `Juniper${kind}`
  const hit = await thread.send(`${word} far away`)
  await f.hub.search.flush()
  const p = await open(kind, app)
  let release!: () => void
  const held = new Promise<void>(r => { release = r })
  try {
    let paused = false
    const url = `**/channels/${thread.id}/messages?*`
    await p.route(url, async route => {
      paused = true
      await held
      await route.fallback().catch(() => {})
    })
    const origin = `#/c/${f.demo.kimaki.id}`
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.evaluate(h => { location.hash = h }, origin)
    await p.waitForFunction(h => location.hash === h, origin)
    await p.waitForTimeout(400)
    await search(p, word)
    const row = p.locator(`[data-result="${hit.id}"]`)
    if (kind === 'phone') await row.tap()
    else await row.click()
    await expect.poll(() => paused).toBe(true)
    await p.goBack()
    await p.waitForTimeout(300)
    const after = { hash: new URL(p.url()).hash, search: await p.locator('.search-page-field input').count() }
    release()
    await p.waitForTimeout(1200)
    expect(new URL(p.url()).hash).toBe(after.hash)
    expect(await p.locator(`#m-${hit.id}.highlight`).count()).toBe(0)
    expect(await p.locator('.search-page-field input').count()).toBe(after.search)
  } finally { release(); await p.context().close() }
}, 40_000)

for (const [kind, app] of layouts) test.skipIf(!ready)(`${kind}: a listed hit whose channel was hidden since does not open it`, async () => {
  const thread = await f.demo.website.threads.create({ name: `Shut room ${kind}` })
  const word = `Hawthorn${kind}`
  const hit = await thread.send(`${word} in a room`)
  await f.hub.search.flush()
  const p = await open(kind, app)
  hidden = new Set()
  try {
    const origin = `#/c/${f.demo.kimaki.id}`
    await f.go(p, origin)
    await search(p, word)
    const row = p.locator(`[data-result="${hit.id}"]`)
    await row.waitFor()
    await access(p, thread.id, false)
    await p.waitForTimeout(400)
    const listed = await row.count()
    if (listed) { if (kind === 'phone') await row.tap(); else await row.click() }
    await p.waitForTimeout(700)
    expect(listed).toBe(0)
    expect(new URL(p.url()).hash).not.toBe(`#/c/${thread.id}`)
    expect(await p.locator(`#m-${hit.id}`).count()).toBe(0)
  } finally { hidden = new Set(); await p.context().close() }
}, 40_000)

test.skipIf(!ready)('desktop: a search scoped to a channel that is hidden since neither lists it nor widens', async () => {
  const room = await f.demo.website.guild.channels.create({ name: 'cellar', type: 0 })
  await f.demo.website.send('Damson outside')
  const inside = await room.send('Damson inside')
  await f.hub.search.flush()
  const p = await open('desktop', {})
  hidden = new Set()
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-header .search-field').click()
    await p.locator('.search-place', { hasText: 'cellar' }).first().click()
    const field = p.locator('.search-page-field input')
    await field.fill('Damson')
    const result = p.locator('.search-panel .result')
    await p.locator(`[data-result="${inside.id}"]`).waitFor()
    await access(p, room.id, false)
    await p.waitForTimeout(600)
    const seen = await result.allInnerTexts()
    expect(seen.some(t => t.includes('inside'))).toBe(false)
    expect(seen.some(t => t.includes('outside'))).toBe(false)
  } finally { hidden = new Set(); await p.context().close() }
}, 40_000)

test.skipIf(!ready)('phone: the panel back arrow while a result is loading leaves the chat where it was', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Far plot phone' })
  const hit = await thread.send('Bramble far away')
  await f.hub.search.flush()
  const p = await f.page('phone', {}, { touch: true, ios: true })
  if (engine === 'webkit') await pairedEvents(f, p)
  let release!: () => void
  const held = new Promise<void>(r => { release = r })
  try {
    let paused = false
    await p.route(`**/channels/${thread.id}/messages?*`, async route => {
      paused = true
      await held
      await route.fallback().catch(() => {})
    })
    const origin = `#/c/${f.demo.kimaki.id}`
    await f.go(p, origin)
    await p.locator('.chat-header').getByRole('button', { name: /Search/ }).first().tap()
    await p.locator('.search-page-field input').fill('Bramble')
    await p.locator(`[data-result="${hit.id}"]`).tap()
    await expect.poll(() => paused).toBe(true)
    await p.locator('.search-panel .panel-back').tap()
    await p.locator('.search-page-field input').waitFor({ state: 'detached' })
    release()
    await p.waitForTimeout(1200)
    expect(new URL(p.url()).hash).toBe(origin)
    expect(await p.locator(`#m-${hit.id}`).count()).toBe(0)
  } finally { release(); await p.context().close() }
}, 40_000)

for (const [kind, app] of layouts) test.skipIf(!ready)(`${kind}: what the last words found stays while the next are looked up, and no grey lines come`, async () => {
  const word = `Rowan${kind}`
  const both = await f.demo.website.send(`${word} berries`), one = await f.demo.website.send(`${word} bark`)
  await f.hub.search.flush()
  const p = await open(kind, app)
  let release!: () => void
  const held = new Promise<void>(r => { release = r })
  try {
    let paused = false
    await p.route('**/client/search?*', async route => {
      if (new URL(route.request().url()).searchParams.get('q') !== `${word} ber`) return route.fallback()
      paused = true
      await held
      await route.continue()
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await search(p, word)
    await p.locator(`[data-result="${both.id}"]`).waitFor()
    await p.locator(`[data-result="${one.id}"]`).waitFor()
    await p.evaluate(() => {
      const seen = { fewest: 99, lines: 0 }
      Object.assign(window, { seen })
      const look = () => {
        seen.fewest = Math.min(seen.fewest, document.querySelectorAll('[data-result]').length)
        seen.lines = Math.max(seen.lines, document.querySelectorAll('.search-body [aria-label="Loading results"], .panel-body [aria-label="Loading results"]').length)
        requestAnimationFrame(look)
      }
      look()
    })
    await search(p, `${word} ber`)
    await expect.poll(() => paused).toBe(true)
    await p.waitForTimeout(200)
    expect(await p.evaluate(() => (window as unknown as { seen: object }).seen)).toEqual({ fewest: 2, lines: 0 })
    release()
    await p.locator(`[data-result="${one.id}"]`).waitFor({ state: 'detached' })
    expect(await p.locator('[data-result]').count()).toBe(1)
    expect(await p.evaluate(() => (window as unknown as { seen: { lines: number } }).seen.lines)).toBe(0)
    // Cleared, nothing of it stays; and words that find nothing say so.
    await search(p, '')
    await expect.poll(() => p.locator('[data-result]').count()).toBe(0)
  } finally { release(); await p.context().close() }
}, 60_000)

// Each find is masked, read for tags and lit as it is drawn: twenty-five of them at every letter kept a slow computer busy.
test.skipIf(!ready)('desktop: a letter typed over the finds draws none of them again', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Harbour' })
  for (let i = 0; i < 6; i++) await thread.send(`The lanterns of pier ${i} are lit.`)
  const p = await open('desktop', {})
  try {
    await f.go(p, `#/c/${thread.id}`)
    const field = await search(p, 'lanterns')
    await expect.poll(() => p.locator('[data-result]').count()).toBe(6)
    // What React holds for a row is another object each time the row is made anew.
    const same = await field.evaluate(async (input: HTMLInputElement) => {
      const held = () => [...document.querySelectorAll('[data-result]')].map((row) => (row as unknown as Record<string, unknown>)[Object.keys(row).find((k) => k.startsWith('__reactProps'))!])
      const was = held()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'lanterns o')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise((r) => requestAnimationFrame(r))
      const now = held()
      return { typed: input.value, rows: now.length, same: now.filter((props, i) => props === was[i]).length }
    })
    expect(same).toEqual({ typed: 'lanterns o', rows: 6, same: 6 })
    await expect.poll(() => p.locator('[data-result] mark, [data-result] .snippet').count()).toBeGreaterThan(5)
  } finally { await p.context().close() }
}, 60_000)

// Of what loads the list breathes as one. Its pictures did so once more by themselves, twice as deep, and a slow computer had
// some thirty motions to begin at a letter.
test.skipIf(!ready)('desktop: the shapes of finds on their way have one motion, their list\'s', async () => {
  const p = await open('desktop', {})
  let answer = () => {}
  const held = new Promise<void>((done) => { answer = done })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await p.route((url) => url.pathname === '/client/search', async (route) => { await held; await route.fallback().catch(() => {}) })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await search(p, 'anything')
    const shapes = p.locator('.search-body .outlines')
    await shapes.locator('.shape-to-come').first().waitFor({ state: 'attached' })
    await p.waitForTimeout(400)
    const moving = await shapes.evaluate((el) => el.getAnimations({ subtree: true }).map((a) => ((a.effect as KeyframeEffect).target as Element).className))
    expect([...new Set(moving)]).toEqual(['outlines'])
  } finally { answer(); await p.context().close() }
}, 60_000)
