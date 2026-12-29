import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.demo.kimaki.send('OrbitQuartz review')
  await f.hub.search.flush()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const draft = 'Keep this selection'
const box = (p: Page) => p.locator('.app > .chat .composer textarea').first()
const position = (p: Page) => box(p).evaluate((e: HTMLTextAreaElement) => [e.value, e.selectionStart, e.selectionEnd])
const focused = (p: Page) => p.evaluate(() => {
  const e = document.activeElement as HTMLElement
  // One ring: round a server's tile, or round the control itself.
  const rings = (el: Element) => { const s = getComputedStyle(el); return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 ? 1 : 0 }
  const tile = e.querySelector('.rail-guild'), rect = e.getBoundingClientRect()
  return {
    ring: rings(e) + (tile ? rings(tile) : 0) === 1,
    visible: rect.top < innerHeight && rect.bottom > 0 && rect.left < innerWidth && rect.right > 0 }
})

async function open(theme: string) {
  const p = await f.page('desktop', { theme })
  const writes: string[] = []
  p.on('request', req => { if (req.method() === 'POST' && req.url().endsWith('/messages')) writes.push(req.method()) })
  await rewriteState(p, s => {
    if (!s.guild) throw Error('Missing fixture server')
    const guild_id = s.guild.id
    const category = (id: string, name: string, position: number) => ({ id, name, position, guild_id, type: 4 })
    const row = (id: string, parent_id: string, position: number) => ({ id, parent_id, guild_id, type: 0, name: `Row ${position}`, position })
    const extras = ['Garden', 'Shed', 'Library'].map((name, i) => ({ id: String(31001 + i), name, icon: null }))
    return { ...s, guilds: [s.guild, ...extras], threads: [], favourites: [], channels: [
      category('32001', 'Earlier', 1), row('33001', '32001', 1),
      category('32002', 'Projects', 2), row(f.demo.kimaki.id, '32002', 1),
      row('33002', '32002', 2), row('33003', '32002', 3), row(f.demo.website.id, '32002', 4),
    ] }
  })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.messages .message', { hasText: 'OrbitQuartz' }).waitFor()
  return { p, writes }
}

for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!behaviour)(`F6 and Shift+F6 move visible focus through the current regions, ${theme}`, async () => {
    const { p, writes } = await open(theme)
    try {
      await p.keyboard.press('Tab')
      expect(await p.locator('.skip-link:focus').count()).toBe(1)
      await p.keyboard.press('Enter')
      await box(p).fill(draft)
      await box(p).evaluate((e: HTMLTextAreaElement) => { e.setSelectionRange(5, 9); e.blur() })
      await p.keyboard.press('Tab')
      expect(await box(p).evaluate(e => e === document.activeElement)).toBe(true)
      const delivered: boolean[] = []
      await p.exposeFunction('regionKey', (reverse: boolean) => delivered.push(reverse))
      await p.evaluate(() => window.addEventListener('keydown', e => {
        if (e.key === 'F6' && e.isTrusted) (window as Window & { regionKey?: (reverse: boolean) => void }).regionKey?.(e.shiftKey)
      }, true))
      const hop = async (selector: string, back = false) => {
        const n = delivered.length
        await p.keyboard.press(back ? 'Shift+F6' : 'F6')
        await expect.poll(() => delivered[n], { timeout: 1000, message: 'Browser did not deliver the region key' }).toBe(back)
        expect(await p.locator(`${selector}:focus`).count(), `focus after ${back ? 'Shift+' : ''}F6: ${selector}`).toBe(1)
        expect(await focused(p)).toMatchObject({ visible: true, ring: true })
        expect(new URL(p.url()).hash).toBe(`#/c/${f.demo.kimaki.id}`)
        expect(await position(p)).toEqual([draft, 5, 9])
      }
      const rail = '.rail .rail-item', channels = '.channel-list .channel.active', messages = '.app > .chat .messages', own = '.user-panel .user-panel-me'
      await hop(rail)
      await hop(channels)
      await hop(own)
      await hop(messages)
      await hop(rail)
      await hop(messages, true)
      await p.keyboard.press('Control+u')
      await p.locator('.members-panel .member').first().waitFor()
      await hop('.members-panel .member')
      await hop(rail)
      await hop('.members-panel .member', true)
      await hop(messages, true)
      await hop(own, true)
      await hop(channels, true)
      await hop(rail, true)
      await p.keyboard.press('Control+Shift+f')
      const query = p.locator('.search-page-field input')
      // Nothing found yet: its field is the stop. The outlines of what comes are none.
      await query.waitFor()
      await hop(messages, true)
      await p.keyboard.press('F6')
      await expect.poll(() => query.evaluate(e => e === document.activeElement)).toBe(true)
      await query.fill('OrbitQuartz')
      await p.locator('.search-panel button.result').first().waitFor()
      await hop(messages, true)
      await hop('.search-panel button.result')
      expect(await query.inputValue()).toBe('OrbitQuartz')
      await p.keyboard.press('Control+k')
      const picker = p.locator('.switcher input')
      await picker.waitFor()
      await p.keyboard.press('F6')
      expect(await picker.evaluate(e => e === document.activeElement)).toBe(true)
      expect(await position(p)).toEqual([draft, 5, 9])
      expect(writes).toEqual([])
    } finally { await p.context().close() }
  }, 30_000)

  test.skipIf(!behaviour)(`list arrows skip disabled rows and collapsed content without activation until Enter, ${theme}`, async () => {
    const { p, writes } = await open(theme)
    try {
      await box(p).fill(draft)
      await box(p).evaluate((e: HTMLTextAreaElement) => e.setSelectionRange(5, 9))
      const current = `#/c/${f.demo.kimaki.id}`
      const row = (id: string) => p.locator(`.channel-list [data-nav="${id}"]`)
      const groups = p.locator('.channel-list button.category-name')
      await groups.first().click()
      await row('33001').waitFor({ state: 'detached' })
      await row('33002').evaluate((e: HTMLButtonElement) => { e.disabled = true })
      await row('33003').evaluate(e => e.setAttribute('aria-disabled', 'true'))
      const servers = p.locator('.rail button.rail-item:has(.rail-guild:not(.rail-home, .rail-face, .rail-dm, .rail-add))')
      await servers.nth(1).evaluate((e: HTMLButtonElement) => { e.disabled = true })
      const moves = async (key: string, target: ReturnType<typeof row>) => {
        await p.keyboard.press(key)
        expect.soft(await target.evaluate(el => el === document.activeElement), `${key} to ${await target.innerText()}`).toBe(true)
        expect.soft(await focused(p)).toMatchObject({ ring: true, visible: true })
        expect(new URL(p.url()).hash).toBe(current)
        expect(await groups.first().getAttribute('aria-expanded')).toBe('false')
        expect(await position(p)).toEqual([draft, 5, 9])
      }
      await servers.first().focus()
      await moves('ArrowDown', servers.nth(2))
      await moves('ArrowUp', servers.first())
      await groups.first().focus()
      await moves('ArrowDown', groups.nth(1))
      await moves('ArrowDown', row(f.demo.kimaki.id))
      await moves('ArrowDown', row(f.demo.website.id))
      await moves('ArrowUp', row(f.demo.kimaki.id))
      await moves('ArrowDown', row(f.demo.website.id))
      await p.keyboard.press('Enter')
      await expect.poll(() => new URL(p.url()).hash, { timeout: 1500 }).toBe(`#/c/${f.demo.website.id}`)
      await expect.poll(() => box(p).inputValue()).toBe('')
      await row(f.demo.kimaki.id).click()
      await expect.poll(() => box(p).inputValue()).toBe(draft)
      expect(writes).toEqual([])
    } finally { await p.context().close() }
  }, 30_000)
}

test.skipIf(!behaviour)('F6 includes the visible split history without opening another thread or changing either draft', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await box(p).fill('Main answer')
    await p.locator('.thread-card', { hasText: 'Fix footer on short turns' }).first().click()
    const side = p.locator('.split-panel .composer textarea')
    await side.fill('Other answer')
    await side.evaluate((e: HTMLTextAreaElement) => e.setSelectionRange(2, 6))
    const route = p.url()
    await p.keyboard.press('Shift+F6')
    expect(await p.locator('.app > .chat .messages:focus').count()).toBe(1)
    await p.keyboard.press('F6')
    expect(await p.locator('.split-panel .messages:focus').count()).toBe(1)
    await p.locator('.split-panel .messages').evaluate((e: HTMLElement) => e.blur())
    await p.keyboard.press('Tab')
    expect(await side.evaluate((e: HTMLTextAreaElement) => [e === document.activeElement, e.value, e.selectionStart, e.selectionEnd])).toEqual([true, 'Other answer', 2, 6])
    expect(await box(p).inputValue()).toBe('Main answer')
    expect(p.url()).toBe(route)
  } finally { await p.context().close() }
}, 30_000)
