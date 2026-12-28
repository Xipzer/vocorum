// Test taps where a finger lands. Several controls have a smaller visible square
// and use an invisible extension, so a bounding box alone isn't enough.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, ready, safeArea, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (ready) await f.stop() })

for (const [width, height] of [[320, 568], [834, 390]] as const) {
  test.skipIf(!behaviour)(`browser ${width}: first server menu holds focus until dismissal, also over a lost connection`, async () => {
    // A phone on its side is a phone too (breakpoints.ts): its list is behind the menu button.
    const phone = width < 768 || height < 600
    const p = await f.page({ width, height }, { theme: 'dark', 'reduce-motion': width >= 768 ? 'on' : 'off' }, { touch: true })
    try {
      // Test the app preference independently of the system one. An anchored
      // menu is hidden until placement, then must accept focus immediately.
      if (width >= 768) await p.emulateMedia({ reducedMotion: 'no-preference' })
      const hellos = engine === 'webkit' ? await pairedEvents(f, p) : null
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (phone) await p.locator('.chat-header .menu').first().tap()
      const trigger = p.locator('.sidebar .side-title')
      const menu = p.locator('.sheet[role=menu]').first()
      const open = async () => {
        await trigger.focus()
        await p.keyboard.press('Enter')
        await menu.waitFor()
        await expect.poll(() => menu.locator('.sheet-item:focus').count()).toBe(1)
      }
      const returned = async () => {
        await menu.waitFor({ state: 'detached' })
        await expect.poll(() => trigger.evaluate(el => el === document.activeElement)).toBe(true)
      }
      await open()
      if (hellos) await expect.poll(hellos).toBe(1)
      const items = menu.locator('.sheet-item:enabled')
      const count = await items.count()
      expect(count).toBeGreaterThan(2)
      for (let i = 1; i <= count; i++) {
        await p.keyboard.press('ArrowDown')
        expect(await items.nth(i % count).evaluate(el => el === document.activeElement)).toBe(true)
      }
      await p.keyboard.press('Shift+Tab')
      expect(await items.last().evaluate(el => el === document.activeElement)).toBe(true)
      await p.keyboard.press('Tab')
      expect(await items.first().evaluate(el => el === document.activeElement)).toBe(true)
      await p.keyboard.press('Escape')
      await returned()
      await open()
      await p.touchscreen.tap(width - 8, 4)
      await returned()
      await open()
      const notifications = menu.getByRole('menuitem', { name: 'Notification Settings' })
      await notifications.focus()
      await p.keyboard.press('Enter')
      const next = phone ? p.locator('.sheet', { has: p.locator('.sheet-title', { hasText: /^Notifications$/ }) }) : p.locator('.sheet-fly')
      await next.locator('.sheet-item:focus').waitFor()
      await p.keyboard.press('ArrowDown')
      expect(await next.locator('.sheet-item:focus').count()).toBe(1)
      await p.keyboard.press('Escape')
      if (!phone) {
        await next.waitFor({ state: 'detached' })
        expect(await notifications.evaluate(el => el === document.activeElement)).toBe(true)
        await p.keyboard.press('Escape')
      }
      await returned()
      await open()
      // A socket the test stands in for (pairedEvents) is none to the page's own event: there a second greeting says it is back.
      const again = hellos ? null : p.waitForEvent('websocket', w => w.url().includes('/client/events'))
      await f.hub.events.close(250)
      await again
      if (hellos) await expect.poll(hellos).toBeGreaterThan(1)
      // The check of his access that follows a greeting.
      await p.waitForTimeout(500)
      expect(await menu.locator('.sheet-item:focus').count()).toBe(1)
      await p.keyboard.press('Escape')
      await returned()
    } finally { await p.context().close() }
  }, 60_000)
}

const misses = (el: Element) => {
  const r = el.getBoundingClientRect()
  return [[0, 0], [-21, 0], [21, 0], [0, -21], [0, 21]].filter(([dx, dy]) =>
    !el.contains(document.elementFromPoint(r.left + r.width / 2 + dx!, r.top + r.height / 2 + dy!)))
}

for (const [width, height, inset, bottom] of [[320, 568, 20, 0], [600, 320, 32, 20], [834, 390, 32, 20]] as const) {
  test.skipIf(!behaviour)(`compact controls ${width}: labelled targets and keyboard access to the whole server menu`, async () => {
    const phone = width < 768 || height < 600
    const p = await f.page({ width, height }, { chatFont: '24' }, { touch: true, ios: true })
    try {
      const top = engine === 'chromium' ? inset : 0
      const foot = engine === 'chromium' ? bottom : 0
      if (top) await safeArea(p, { top, bottom: foot })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const title = p.locator('.chat-header .chat-title')
      await title.waitFor()
      if (phone) {
        expect.soft(await title.evaluate(el => {
          const r = el.closest('.chat-titles')!.getBoundingClientRect()
          return [-21, 21].every(dy => el.contains(document.elementFromPoint(r.x + 20, r.y + r.height / 2 + dy)))
        }), 'both lines lead to the channel page').toBe(true)
      }
      const skip = p.getByRole('button', { name: 'Skip to the conversation' })
      await skip.focus()
      await p.keyboard.press('Tab')
      await p.keyboard.press('Shift+Tab')
      await expect.poll(() => skip.evaluate(el => el.matches(':focus-visible'))).toBe(true)
      expect.soft((await skip.boundingBox())!.y).toBeGreaterThanOrEqual(top)
      await p.keyboard.press('Tab')
      if (phone) await p.getByRole('button', { name: 'Channels' }).first().tap()
      const list = p.getByRole('navigation', { name: 'Channels' })
      const trigger = list.locator('.side-title')
      await trigger.waitFor()
      expect.soft(await trigger.evaluate(misses)).toEqual([])
      for (const name of [/Invite people/, /Filter threads by status/, /^Agents/, /^Machines/, /^Inbox/]) {
        const button = list.getByRole('button', { name }).first()
        expect.soft(await button.evaluate(misses), name.source).toEqual([])
      }
      await trigger.focus()
      await p.keyboard.press('Enter')
      const menu = p.locator('.sheet[role=menu]')
      await menu.waitFor()
      // The chat preference doesn't enlarge the menu. Exercise a text-only
      // enlargement independently, keeping the real labels, icons and controls.
      await p.addStyleTag({ content: '.sheet .sheet-item-text { font-size: 24px; line-height: 1.3 }' })
      const rows = menu.locator('.sheet-item:enabled')
      const count = await rows.count()
      expect(count).toBeGreaterThan(2)
      expect.soft(await rows.evaluateAll(items => items.filter(item => {
        const r = item.getBoundingClientRect(), text = item.querySelector('.sheet-item-text')!.getBoundingClientRect()
        return r.height < 44 || text.top < r.top || text.bottom > r.bottom
      }).map(item => item.textContent))).toEqual([])
      const bounds = (await menu.boundingBox())!
      expect.soft(bounds.y).toBeGreaterThanOrEqual(top)
      expect.soft(bounds.y + bounds.height).toBeLessThanOrEqual(height)
      const visited = new Set<string>()
      for (let i = 0; i < count; i++) {
        await p.keyboard.press('ArrowDown')
        const item = menu.locator('.sheet-item:focus')
        visited.add(await item.innerText())
        expect.soft(await item.evaluate(el => {
          const css = getComputedStyle(el)
          return css.outlineStyle !== 'none' && parseFloat(css.outlineWidth) > 0 && css.outlineColor !== 'transparent'
        }), 'visible keyboard ring').toBe(true)
        const r = (await item.boundingBox())!
        expect.soft(r.y).toBeGreaterThanOrEqual(top - 1)
        expect.soft(r.y + r.height).toBeLessThanOrEqual(height - foot + 1)
      }
      expect(visited.size).toBe(count)
      await p.keyboard.press('Escape')
      await menu.waitFor({ state: 'detached' })
      await expect.poll(() => trigger.evaluate(el => el === document.activeElement)).toBe(true)
    } finally { await p.context().close() }
  }, 60_000)
}
