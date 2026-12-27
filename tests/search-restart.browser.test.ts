// Search over a restart of the hub, which every update brings. What he found stands as it did in every frame, on the page he
// had turned to, and is read anew without a word; what he asked for meanwhile comes by itself. (The lost line and the greeting
// after it were both taken for a change of what he may see: the page numbers went twice, the magnifier was a ring twice, the
// third page became the first, the pictures under Recent went and the filters he was choosing closed.)
import type { Page } from 'playwright-core'
import { AttachmentBuilder, type TextChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { snowflake } from '../src/config.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'
import { searchServer } from './whole-server-search.ts'

let f: Fold
const base = BigInt(snowflake()) - 1000n
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const { default: sharp } = await import('sharp')
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#3467bd' } }).png().toBuffer()
  await f.demo.kimaki.send({ content: 'The pier', files: [new AttachmentBuilder(png, { name: 'pier.png' })] })
  await f.hub.search.flush()
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

/** Search open in this chat, or `all` in the whole server, where 120 notes in `where` hold the word orchard, the newest first.
 *  `s.newer` more came since, `s.asked` is from where on each page was asked for, and with `s.held` it waits for that.
 *  The newest twelve can be in another chat, `above`, and are gone with it (`s.gone`). */
async function open(touch: boolean, word = 'orchard', { all = false, where = f.demo.kimaki, real = '', above }: { all?: boolean; where?: TextChannel; real?: string; above?: TextChannel } = {}) {
  const p = await f.page(touch ? 'phone' : 'desktop', {}, { touch, ios: touch }), hub = await hubGap(f, p, touch)
  const s = { newer: 0, asked: [] as number[], held: undefined as Promise<void> | undefined, gone: false }
  await p.route('**/client/search?*', async (r) => {
    const q = new URL(r.request().url()).searchParams, offset = Number(q.get('offset'))
    if (!q.get('q')?.startsWith('orchard')) return r.fallback()
    s.asked.push(offset)
    await s.held
    const total = (s.gone ? 108 : 120) + s.newer, results = Array.from({ length: Math.min(25, total - offset) }, (_, i) => {
      const n = total - offset - i, { id, name } = (n > 108 && above) || where
      const message = { id: n === 110 && real ? real : String(base + BigInt(n)), channel_id: id, content: `Note ${n} of the orchard`, author: { id: f.demo.bot.user!.id, username: 'Helper', bot: true }, attachments: [], embeds: [], timestamp: new Date(Date.UTC(2026, 5, 1, 0, n)).toISOString() }
      return { channel: { id, name, type: 0 }, message, snippet: null }
    })
    await r.fulfill({ json: { total, results } }).catch(() => {})
  })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (!touch) await p.keyboard.press(all ? 'Control+Shift+f' : 'Control+f')
  else if (all) await searchServer(p)
  else await p.locator('.chat-header [aria-label="Search messages"]:visible').first().tap()
  const field = p.getByRole('textbox', { name: 'Search messages' })
  await field.waitFor()
  if (word) await field.fill(word)
  return { p, hub, s, field, note: (n: number) => p.locator(`.result[data-result="${base + BigInt(n)}"]`) }
}
const RING = '.search-mark [role=status]', AT = '.search-pages [aria-current]'
const page = (p: Page, n: number) => p.locator('.search-pages').getByRole('button', { name: String(n), exact: true })

test.skipIf(!behaviour)('computer: the page he turned to, its numbers and the magnifier stand while the hub restarts', async () => {
  const { p, hub, s, note } = await open(false)
  try {
    await page(p, 3).click()
    await note(70).waitFor()
    s.asked.length = 0
    const said = await hub.restart(`${RING}, .search-panel .result, .search-toolbar [role=status], ${AT}`)
    expect(said).toHaveLength(1)
    expect(said[0]).toMatch(/^120 results, [^]*Note 70 of the orchard[^]*, 3$/)
    expect(s.asked, 'read anew, once').toEqual([50])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: a page he turns to while the hub restarts comes by itself, and not the first one', async () => {
  const { p, hub, note } = await open(false)
  try {
    await page(p, 2).click()
    await note(95).waitFor()
    await hub.away({ update: true })
    await page(p, 4).click()
    await p.waitForTimeout(700)
    await hub.back()
    await note(45).waitFor()
    expect(await p.locator(AT).innerText()).toBe('4')
    expect(await p.locator('.search-panel .result').count()).toBe(25)
  } finally { await p.context().close() }
}, 60_000)

for (const touch of [false, true]) test.skipIf(!behaviour)(`${touch ? 'phone' : 'computer'}: words he types while the hub restarts are looked up by themselves once it is back`, async () => {
  const { p, hub, field, note } = await open(touch, '')
  try {
    await hub.away({ update: true })
    await field.fill('orchard')
    await p.waitForTimeout(700)
    await hub.back()
    await note(120).waitFor()
    expect(await p.locator('.search-panel .search-error').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: read far down, the rows stay under his eye over a restart, with what came meanwhile above them', async () => {
  const { p, hub, s, note } = await open(true)
  try {
    const body = p.locator('.search-body')
    await note(120).waitFor()
    await expect.poll(async () => { await body.evaluate((el) => { el.scrollTop = el.scrollHeight }); return p.locator('.search-panel .result').count() }).toBeGreaterThanOrEqual(75)
    await expect.poll(() => p.locator('.search-panel .outlines').count()).toBeLessThanOrEqual(1)
    await note(80).evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await p.waitForTimeout(300)
    const top = () => note(80).evaluate((el) => el.getBoundingClientRect().top), before = await top()
    s.newer = 3
    s.asked.length = 0
    const said = await hub.restart(`${RING}, .search-error, .result[data-result="${base + 80n}"]`)
    expect(said).toHaveLength(1)
    expect(said[0]).toContain('Note 80 of the orchard')
    await note(123).waitFor({ state: 'attached' })
    expect(s.asked.slice(0, 3)).toEqual([0, 25, 50])
    expect(Math.abs(await top() - before)).toBeLessThan(2)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: the row he reads stays under his eye as a chat goes whose rows stand above it', async () => {
  const above = await f.demo.kimaki.guild.channels.create({ name: 'leaves', type: 0 })
  const { p, s, note } = await open(true, 'orchard', { all: true, above })
  try {
    await note(120).waitFor()
    // As on an iPhone whose browser does not hold a list's place by itself.
    await p.addStyleTag({ content: '.search-body { overflow-anchor: none }' })
    await note(100).evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await p.waitForTimeout(300)
    const before = await note(100).evaluate((el) => el.getBoundingClientRect().top)
    // Its place in every frame, from now on.
    await note(100).evaluate((el) => {
      const seen: number[] = (window as any).seen = []
      const look = () => { seen.push(el.isConnected ? el.getBoundingClientRect().top : NaN); requestAnimationFrame(look) }
      look()
    })
    s.gone = true
    await above.delete()
    await note(109).waitFor({ state: 'detached' })
    await p.waitForTimeout(600)
    const off = await p.evaluate((at) => Math.max(...(window as any).seen.map((y: number) => Math.abs(y - at))), before)
    expect(off).toBeLessThan(2)
    expect(await note(120).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: as the chat goes whose row he stands on, what he types is in Search again', async () => {
  const above = await f.demo.kimaki.guild.channels.create({ name: 'leaves', type: 0 })
  const { p, s, field, note } = await open(false, 'orchard', { all: true, above })
  try {
    await note(118).focus()
    s.gone = true
    await above.delete()
    await note(118).waitFor({ state: 'detached' })
    await expect.poll(() => field.evaluate((el) => el === document.activeElement), { timeout: 3000 }).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: at the end of the rows as the hub restarts, the next ones come by themselves, each asked for once', async () => {
  const { p, hub, s, note } = await open(true)
  try {
    await note(120).waitFor()
    await expect.poll(() => s.asked.length).toBeGreaterThan(0)
    await p.waitForTimeout(500)
    const rows = p.locator('.search-panel .result'), had = await rows.count()
    await hub.away({ update: true })
    await p.locator('.search-body').evaluate((el) => { el.scrollTop = el.scrollHeight })
    await p.waitForTimeout(700)
    s.asked.length = 0
    await hub.back()
    await expect.poll(() => rows.count()).toBeGreaterThan(had)
    await p.waitForTimeout(300)
    // What he had asked for by then waited for the hub, and goes first. What stands is read anew, and from there on each once.
    const [waited, ...anew] = s.asked
    expect(waited).toBe(25)
    expect(anew.slice(0, had / 25 + 1)).toEqual(Array.from({ length: had / 25 + 1 }, (_, i) => i * 25))
    expect(new Set(anew).size).toBe(anew.length)
    expect(await p.locator('.search-error').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

for (const touch of [false, true]) test.skipIf(!behaviour)(`${touch ? 'phone' : 'computer'}: the count of the messages found stands on their tab while he looks at another one`, async () => {
  const { p, hub, note } = await open(touch)
  try {
    await note(120).waitFor()
    const tab = p.getByRole('tab', { name: 'Media', exact: true })
    await (touch ? tab.tap() : tab.click())
    expect(await hub.restart('.search-tabs [role=tab]:first-child, .search-tabs .search-tab-room')).toHaveLength(1)
    expect(await p.getByRole('tab', { name: /^Messages/ }).evaluate((el) => el.getAttribute('aria-label') ?? el.textContent)).toBe('Messages (120)')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: the filters he is choosing stay open with his choice, and look for it after', async () => {
  const { p, hub, field, note } = await open(false)
  try {
    await note(120).waitFor()
    await p.getByRole('button', { name: 'Filters' }).click()
    await p.locator('#filter-has').selectOption('link')
    const picks = '.search-filters .search-filter-picks'
    await p.locator(picks).waitFor()
    expect(await hub.restart(picks)).toHaveLength(1)
    await p.getByRole('button', { name: 'Apply Filters' }).click()
    await expect.poll(() => field.inputValue()).toContain('has:link')
  } finally { await p.context().close() }
}, 60_000)

for (const touch of [false, true]) test.skipIf(!behaviour)(`${touch ? 'phone' : 'computer'}: the pictures under Recent stand while the hub restarts`, async () => {
  const { p, hub } = await open(touch, '', { all: true })
  try {
    await p.getByRole('tab', { name: 'Recent', selected: true }).waitFor()
    await p.locator('.search-media button').first().waitFor()
    expect(await hub.restart('.search-panel .search-media button')).toHaveLength(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: a hit he opens as the hub is back opens, though the list is read anew meanwhile', async () => {
  const { id } = await f.demo.website.send('Note 110 of the orchard'), { p, hub, s } = await open(false, 'orchard', { all: true, where: f.demo.website, real: id })
  const hit = p.locator(`.result[data-result="${id}"]`)
  let read = () => {}, list = () => {}
  try {
    await hit.waitFor()
    const opened = new Promise<void>((r) => { read = r })
    await p.route(`**/client/channels/${f.demo.website.id}/messages*`, async (r) => { await opened; await r.fallback() })
    await hub.away({ update: true })
    s.held = new Promise<void>((r) => { list = r })
    s.asked.length = 0
    await hub.back()
    await expect.poll(() => s.asked.length).toBe(1)
    await hit.click()
    await expect.poll(() => hit.getAttribute('aria-busy')).toBe('true')
    const answer = p.waitForResponse((r) => r.url().includes('/client/search?'))
    list()
    await answer
    await p.waitForTimeout(200)
    expect(await hit.getAttribute('aria-busy')).toBe('true')
    read()
    await expect.poll(() => new URL(p.url()).hash).toBe(`#/c/${f.demo.website.id}`)
  } finally { read(); list(); await p.context().close() }
}, 60_000)
