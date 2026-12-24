import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const garden = '30002', replacement = '30003'
const filename = 'Keep this draft'
async function fixture(theme: string) {
  const p = await f.page({ width: 1024, height: 360 }, { theme, chatFont: '24', 'reduce-motion': 'on' })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  let refresh!: (id?: string) => void, release!: () => void, announce!: () => void, changing = false
  const pending = new Promise<void>(resolve => { announce = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  await p.routeWebSocket('**/client/events', client => {
    client.connectToServer()
    refresh = (id = garden) => {
      changing = true
      client.send(JSON.stringify({ t: 'ACCESS_CHANGED', d: { guild_id: id } }))
    }
  })
  await rewriteState(p, state => ({ ...state, guilds: [...state.guilds,
    { id: changing ? replacement : garden, name: 'Garden', permissions: changing ? '1024' : '1040', icon: null },
  ] }))
  await p.route('**/client/state', async r => {
    if (changing) { announce(); await gate }
    await r.fallback()
  })
  const writes: { path: string; body: unknown }[] = []
  await p.route(/\/client\/(?:guilds\/\d+\/settings|notifications\/\d+)$/, async r => {
    writes.push({ path: new URL(r.request().url()).pathname, body: r.request().postDataJSON() })
    await r.fulfill({ json: {} })
  })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.addStyleTag({ content: '.sheet-item-text { font-size: 24px; line-height: 1.3 }' })
  const box = p.locator('.composer textarea'); await box.fill(filename)
  const home = p.locator('.rail [data-rail-server].active')
  const target = p.locator('.rail [data-rail-server][aria-label^="Garden"]')
  const action = p.getByRole('menuitemcheckbox', { name: 'Hide Muted Channels' })
  const menu = p.locator('.sheet-layer')
  const finish = async () => { release(); await p.context().close() }
  return { p, box, home, target, action, menu, writes, refresh: () => refresh(), current: () => refresh(f.demo.kimaki.guildId), pending, release, finish }
}

// Back from the menu's first row, over its foot, to the one asked for.
const reach = async (p: Page, action: Locator) => {
  for (let i = 0; i < 9; i++) {
    await p.keyboard.press('Shift+Tab')
    if (await action.evaluate(el => el === document.activeElement)) return
  }
}

for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!behaviour || engine !== 'chromium')(`${theme}: the server title is actionable only after current access is known`, async () => {
    const { p, current, pending, menu, release, box, writes, finish } = await fixture(theme)
    try {
      const title = p.locator('.side-title')
      current()
      await pending
      expect(await title.isDisabled()).toBe(true)
      await title.evaluate((b: HTMLButtonElement) => b.click())
      expect(await menu.count()).toBe(0)
      release()
      await expect.poll(() => title.isEnabled()).toBe(true)
      expect(await menu.count()).toBe(0)
      await title.press('Enter')
      await p.getByRole('menuitem', { name: 'Server Settings', exact: true }).click()
      await p.getByRole('dialog', { name: 'Server settings' }).waitFor()
      expect(await box.inputValue()).toBe(filename)
      expect(writes).toEqual([])
    } finally { await finish() }
  })

  test.skipIf(!behaviour || engine !== 'chromium')(`${theme}: folding the server rail retires its menu and moves focus to a visible control`, async () => {
    const { p, box, target, action, menu, writes, finish } = await fixture(theme)
    try {
      await target.press('Shift+F10')
      await action.waitFor()
      await reach(p, action)
      expect(await action.evaluate(el => el === document.activeElement)).toBe(true)
      await p.keyboard.press('Control+Alt+b')
      await p.waitForFunction(() => document.documentElement.dataset.railCollapsed === 'true')
      expect.soft(await menu.count()).toBe(0)
      if (await action.count()) await p.keyboard.press('Enter')
      await menu.waitFor({ state: 'detached' })
      await p.keyboard.press('Tab')
      expect.soft(await p.evaluate(() => document.activeElement?.closest('.rail') === null)).toBe(true)
      await p.keyboard.press('Control+Alt+b')
      await target.waitFor()
      expect(await box.inputValue()).toBe(filename)
      expect(writes).toEqual([])
    } finally { await finish() }
  })

  test.skipIf(!behaviour || engine !== 'chromium')(`${theme}: an unresolved access refresh cannot keep a menu for the previous server at this position`, async () => {
    const { p, target, action, menu, writes, refresh, pending, release, finish, box } = await fixture(theme)
    try {
      await target.press('Shift+F10')
      await action.waitFor()
      const old = await target.elementHandle()
      refresh()
      await pending
      await menu.waitFor({ state: 'detached' })
      await target.click({ button: 'right' })
      await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
      expect.soft(await menu.count(), 'do not re-open with the old access snapshot').toBe(0)
      release()
      await expect.poll(() => old!.evaluate(el => el.isConnected)).toBe(false)
      expect.soft(await menu.count(), 'no action for the old server should survive replacement').toBe(0)
      if (await action.count()) await action.click()
      await menu.waitFor({ state: 'detached' })
      await target.press('Shift+F10')
      await action.waitFor()
      expect(await p.getByRole('menuitem', { name: 'Create Channel', exact: true }).count()).toBe(0)
      await action.click()
      await expect.poll(() => writes.some(w => w.path === `/client/guilds/${replacement}/settings`)).toBe(true)
      expect(writes).toEqual([{ path: `/client/guilds/${replacement}/settings`, body: { hide_muted_channels: true } }])
      expect(await box.inputValue()).toBe(filename)
    } finally { await finish() }
  })

  test.skipIf(!behaviour || engine !== 'chromium')(`${theme}: two competing server menus keep a lower action, notification and Escape on the second icon`, async () => {
    const { p, box, home, target, action, menu, writes, finish } = await fixture(theme)
    try {
      await home.press('Shift+F10')
      await action.waitFor()
      const r = (await target.boundingBox())!
      await p.mouse.click(r.x + r.width / 2, r.y + r.height / 2, { button: 'right' })
      await expect.poll(() => p.locator('.sheet-title').allTextContents()).toEqual(['Garden'])
      if (!(await p.locator('.sheet-item:focus').count())) await p.keyboard.press('Tab')
      await p.locator('.sheet-item:focus').waitFor()
      await reach(p, action)
      expect(await action.evaluate(el => {
        const b = el.getBoundingClientRect()
        return { focus: el === document.activeElement, inside: b.bottom <= innerHeight, hit: el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)) }
      })).toEqual({ focus: true, inside: true, hit: true })
      await p.keyboard.press('Enter')
      await menu.waitFor({ state: 'detached' })
      await expect.poll(() => target.evaluate(el => el === document.activeElement)).toBe(true)
      await target.press('Shift+F10')
      await p.getByRole('menuitem', { name: 'Notification Settings' }).press('ArrowRight')
      const nothing = p.getByRole('menuitemradio', { name: 'Nothing', exact: true })
      await nothing.waitFor()
      await nothing.press('Enter')
      await menu.waitFor({ state: 'detached' })
      await expect.poll(() => writes.length).toBe(2)
      expect(writes).toEqual([{ path: `/client/guilds/${garden}/settings`, body: { hide_muted_channels: true } }, { path: `/client/notifications/${garden}`, body: { level: 'nothing' } }])
      await target.press('Shift+F10')
      await action.waitFor()
      await p.keyboard.press('Escape')
      await menu.waitFor({ state: 'detached' })
      expect(await target.evaluate(el => el === document.activeElement)).toBe(true)
      expect(await box.inputValue()).toBe(filename)
    } finally { await finish() }
  })
}
