// A result pressed in a phone's Search, or a notification in its page, opens another chat: the page went at
// once, and what had been under it (the old chat, or the list) was drawn beneath the new chat as that slid in. Now what
// he pressed stands until the new chat comes, and lies beneath as that slides in.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, home = '', there = '', found = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  const guild = f.demo.kimaki.guild, parent = f.demo.kimaki.parentId
  const a = await guild.channels.create({ name: 'estuary', parent }), b = await guild.channels.create({ name: 'headland', parent })
  for (let i = 0; i < 20; i++) await a.send(`Shingle ${i}`)
  for (let i = 0; i < 20; i++) await b.send(`Bracken ${i}`)
  found = (await b.send('Cormorant roost, far side')).id
  home = a.id
  there = b.id
}, 90_000)
afterAll(async () => { await f?.stop() })

/** What each frame shows: the page itself, its copy, or neither while the chat is still the old one. */
const watch = (p: Page, there: string) => p.evaluate((there) => {
  const seen: string[] = []
  Object.assign(window, { seen })
  const look = () => {
    const page = document.querySelector('.side-panel.search-panel'), copy = document.querySelector('.chat-ghost'), chat = document.querySelector('.app > .chat')
    const now = page ? 'the page' : copy && location.hash.includes(there) && Number((copy as HTMLElement).style.zIndex) > 30 ? 'a copy in the way' : copy ? (copy.shadowRoot?.querySelector('.search-panel') ? 'its copy' : 'a copy of the old chat') : chat?.textContent?.includes('Shingle') && !chat.textContent.includes('Bracken') ? 'the old chat' : 'the new chat'
    if (seen.at(-1) !== now) seen.push(now)
    requestAnimationFrame(look)
  }
  look()
}, there)
const seen = (p: Page) => p.evaluate(() => (window as unknown as { seen: string[] }).seen)

for (const [list, from] of [[false, 'another chat'], [true, 'another chat'], [true, 'its own chat']] as const) test.skipIf(!behaviour)(`a phone: a Search result opens its chat with nothing else drawn between (Search over ${list ? 'the list, with ' : ''}${from}${list ? ' beneath' : ''})`, async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    // The copy's own root is closed; here it is looked into.
    await p.addInitScript(() => { const own = Element.prototype.attachShadow; Element.prototype.attachShadow = function () { return own.call(this, { mode: 'open' }) } })
    await f.go(p, `#/c/${from === 'its own chat' ? there : home}`)
    await p.locator('.chat-history .message').first().waitFor()
    if (list) {
      await p.locator('.chat-header .menu').first().tap()
      await p.locator('.sidebar [data-nav]').first().waitFor()
      await p.waitForTimeout(600)
    }
    await p.keyboard.press('Control+Shift+F')
    await p.locator('.search-page-field input').fill('Cormorant')
    const hit = p.locator(`[data-result="${found}"]`)
    await hit.waitFor()
    await p.waitForTimeout(500)
    await watch(p, there)
    await hit.tap()
    await p.locator(`#m-${found}`).waitFor()
    await p.waitForFunction(() => !document.querySelector('.chat-ghost') && document.getAnimations().every((x) => x.playState !== 'running'))
    await expect.poll(() => seen(p)).toEqual(['the page', 'its copy', 'the new chat'])
    // Back brings Search again, on the same result; from the list it is the list.
    await p.locator('.chat-header .menu').first().tap()
    if (!list) await hit.waitFor()
    await expect.poll(() => p.locator('.chat-ghost').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a phone: a result in the chat he is in leaves no copy behind', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${there}`)
    await p.locator('.chat-history .message').first().waitFor()
    await p.keyboard.press('Control+Shift+F')
    await p.locator('.search-page-field input').fill('Cormorant')
    await p.locator(`[data-result="${found}"]`).tap()
    await p.locator('.search-page-field').waitFor({ state: 'detached' })
    await expect.poll(() => p.locator('.chat-ghost').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

const LEAVES = [
  ['phone', 'Search', 'phone'],
  ['iPad', 'Search', { width: 820, height: 1180 }],
  ['phone', 'Pins', 'phone'],
  ['iPad', 'Pins', { width: 820, height: 1180 }],
] as const
for (const [device, list, size] of LEAVES) {
  test.skipIf(!behaviour)(`${device}: ${list} goes off the chat as on Back when he opens a message of that chat from it`, async () => {
    const c = await f.demo.kimaki.threads.create({ name: `Harbour log ${device} ${list}` })
    for (let i = 0; i < 40; i++) await c.send(i === 30 ? `Cormorant ${c.name}` : `Tide ${i}`)
    await (await c.messages.fetch({ limit: 50 })).find((x) => x.content.startsWith('Cormorant'))!.pin()
    const p = await f.page(size, {}, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${c.id}`)
      await p.locator('.app > .chat .message').first().waitFor()
      const row = list === 'Search' ? p.locator('[data-result]').first() : p.locator('.pin-text').first()
      if (list === 'Search') {
        await p.keyboard.press('Control+Shift+F')
        await p.locator('.search-page-field input').fill(`Cormorant ${c.name}`)
      } else {
        await p.locator('.app > .chat .chat-header button.chat-title').first().tap()
        await p.locator('.channel-panel').getByRole('tab', { name: 'Pins' }).tap()
      }
      await row.waitFor()
      await p.waitForTimeout(600)
      await p.evaluate(() => {
        const w = window as unknown as { seen: Array<[at: number, over: number]> }
        w.seen = []
        let n = 0
        const look = () => {
          w.seen.push([performance.now(), document.querySelectorAll('.chat-ghost, .sheet-layer[data-leaving]').length])
          if (++n < 90) requestAnimationFrame(look)
        }
        look()
      })
      await row.tap()
      await expect.poll(() => p.evaluate(() => (window as unknown as { seen: number[] }).seen.length)).toBe(90)
      const seen = await p.evaluate(() => (window as unknown as { seen: Array<[number, number]> }).seen), goes = seen.filter(([, over]) => over)
      expect((goes.at(-1)?.[0] ?? 0) - (goes[0]?.[0] ?? 0), 'ms in which it goes').toBeGreaterThan(80)
      expect(seen.at(-1)![1]).toBe(0)
      expect(await p.locator('.app > .chat').evaluate((el) => [getComputedStyle(el).transform, getComputedStyle(el).filter])).toEqual(['none', 'none'])
      const text = p.locator('.app > .chat .message', { hasText: 'Cormorant' }).first()
      expect(await text.evaluate((el) => { const b = el.getBoundingClientRect(); return b.top > 0 && b.bottom < innerHeight })).toBe(true)
      // And Back brings the list he left.
      if (device === 'phone') await p.locator('.app > .chat .chat-header button').first().tap()
      else await p.goBack()
      await row.waitFor()
    } finally { await p.context().close() }
  }, 60_000)
}
