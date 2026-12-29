import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, safeArea, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'
import type { Locator, Page } from 'playwright-core'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const route = () => `#/c/${f.demo.kimaki.id}`
const servers = '.rail button.rail-item:has(.rail-guild:not(.rail-home, .rail-face, .rail-dm, .rail-add))'
const other = '20002'
async function fixtures(p: Page, restricted = false, home = true) {
  const read: Record<string, string>[] = [], notices: string[] = []
  await rewriteState(p, state => {
    if (!state.guild) throw new Error('Missing fixture server')
    const extra = Array.from({ length: 8 }, (_, i) => ({ id: String(20002 + i), name: i ? `Dock ${i + 2}` : 'Garden', icon: null }))
    const item = (id: string, guild_id: string, type: number, parent_id: string | null = null) => ({
      id, guild_id, type, parent_id, name: `Room ${id}`, last_message_id: `800${id}`, position: 0,
    })
    const group = { ...item('201', state.guild.id, 4), name: 'Workshop', last_message_id: null, permissions: restricted ? '1024' : '1040' }
    const channels = [group, item('202', state.guild.id, 0, group.id), item('203', state.guild.id, 0), item('204', other, 0), item('205', extra[1]!.id, 0)]
    const threads = [item('206', state.guild.id, 11, '202'), item('207', other, 11, '204')]
    const seen = Object.fromEntries([...state.channels, ...state.threads].map(c => [c.id, 'last_message_id' in c ? c.last_message_id ?? '1' : '1']))
    return { ...state, private_channels: home ? state.private_channels ?? [] : undefined,
      guilds: [...state.guilds, ...extra], channels: [...state.channels, ...channels], threads: [...state.threads, ...threads],
      read: { ...state.read, ...seen, ...Object.fromEntries([...channels, ...threads].map(c => [c.id, '1'])) } }
  })
  await p.route('**/client/read', async r => {
    if (r.request().method() !== 'PUT') return r.continue()
    read.push(r.request().postDataJSON().read)
    await r.fulfill({ json: {} })
  })
  await p.route('**/client/notifications/*', async r => {
    notices.push(new URL(r.request().url()).pathname.split('/').at(-1)!)
    await r.fulfill({ json: {} })
  })
  await f.go(p, route())
  return { read, notices }
}

async function pressIcon(p: Page, icon: Locator) {
  const r = (await icon.boundingBox())!
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }] })
  const card = p.locator('.sheet-layer.pop > .sheet')
  try { await card.waitFor() } finally {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await cdp.detach()
  }
  return card
}

for (const theme of ['vocorum', 'dark']) {
  for (const home of [true, false]) test.skipIf(!behaviour)(`${theme}: numbered rail destinations ${home ? 'with' : 'without'} Direct messages respect the draft and menu`, async () => {
    const p = await f.page('desktop', { theme })
    try {
      await fixtures(p, false, home)
      const icons = p.locator(servers)
      const dms = p.locator('.rail button[aria-label="Direct Messages"]')
      expect(await dms.count()).toBe(Number(home))
      const box = p.locator('.composer textarea')
      await box.fill('Keep this draft')
      // From the box too, and the words stay in the chat they were written in.
      await p.keyboard.press(`Control+${home ? 3 : 2}`)
      await expect.poll(() => icons.nth(1).getAttribute('aria-current')).toBe('true')
      await p.keyboard.press(`Control+${home ? 2 : 1}`)
      await expect.poll(() => icons.first().getAttribute('aria-current')).toBe('true')
      expect(await box.inputValue()).toBe('Keep this draft')
      await icons.first().focus()
      await icons.first().dispatchEvent('keydown', { key: '9', ctrlKey: true, isComposing: true, bubbles: true })
      expect(await icons.first().getAttribute('aria-current')).toBe('true')
      const firstServer = home ? 2 : 1
      for (let n = 9; n >= firstServer; n--) {
        await p.keyboard.press(`Control+${n}`)
        await expect.poll(() => icons.nth(n - firstServer).getAttribute('aria-current')).toBe('true')
      }
      if (home) {
        await p.keyboard.press('Control+1')
        await expect.poll(() => dms.getAttribute('aria-current')).toBe('true')
        await dms.focus()
        await p.keyboard.press('Control+2')
        await expect.poll(() => icons.first().getAttribute('aria-current')).toBe('true')
      }
      await p.locator('.side-title').press('Enter')
      await p.locator('.sheet-item:focus').waitFor()
      await p.keyboard.press('Control+3')
      await p.keyboard.press('Escape')
      await p.locator('.sheet-layer').waitFor({ state: 'detached' })
      expect(await icons.first().getAttribute('aria-current')).toBe('true')
      expect(await box.inputValue()).toBe('Keep this draft')
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`${theme}: a read-only category has no edit or create action`, async () => {
    const p = await f.page('desktop', { theme })
    try {
      await fixtures(p, true)
      await p.locator('.category-name', { hasText: 'Workshop' }).click({ button: 'right' })
      await p.getByRole('menuitem', { name: 'Mark As Read', exact: true }).waitFor()
      expect(await p.getByRole('menuitem', { name: /Edit category|Create Channel/i }).count()).toBe(0)
      await p.keyboard.press('Escape')
      await p.locator('.sheet-layer').waitFor({ state: 'detached' })
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`${theme}: category actions are scoped to the category and its threads`, async () => {
    const p = await f.page('desktop', { theme })
    try {
      const { read } = await fixtures(p)
      const category = p.locator('.category-name', { hasText: 'Workshop' })
      await category.click({ button: 'right' })
      const edit = p.getByRole('menuitem', { name: 'Edit Category', exact: true })
      await p.getByRole('menuitem', { name: 'Mark As Read', exact: true }).click()
      await expect.poll(() => read.find(write => '202' in write)).toEqual({ '202': '800202', '206': '800206' })
      await category.click({ button: 'right' })
      expect(await edit.count()).toBe(1)
      await edit.click()
      await p.locator('.settings-layer').waitFor()
      expect(await p.locator('.settings-layer').innerText()).toContain('Workshop')
      await p.keyboard.press('Escape')
      await p.locator('.settings-layer').waitFor({ state: 'detached' })
      expect(p.url().endsWith(route())).toBe(true)
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`${theme}: right-click targets the inactive icon, then the current header`, async () => {
    const p = await f.page('desktop', { theme })
    try {
      const { read } = await fixtures(p)
      const header = p.locator('.side-title')
      // WebKit and Chromium end a block's innerText differently: the name is its text.
      const name = (await header.innerText()).trim()
      const target = p.locator('.rail button[aria-label^="Garden"]')
      for (const [button, title, expected] of [
        [target, 'Garden', { '204': '800204', '207': '800207' }],
        [header, name, { '202': '800202', '203': '800203', '206': '800206' }],
      ] as const) {
        await button.click({ button: 'right' })
        const action = p.getByRole('menuitem', { name: 'Mark As Read' })
        await action.waitFor()
        expect(await p.locator('.sheet-title').textContent()).toBe(title)
        await p.keyboard.press('ArrowDown')
        await p.locator('.sheet-item:focus').waitFor()
        await p.keyboard.press('Escape')
        await action.waitFor({ state: 'detached' })
        expect(await button.evaluate(el => el === document.activeElement)).toBe(true)
        await button.click({ button: 'right' })
        await action.click()
        const [one] = Object.keys(expected)
        await expect.poll(() => read.find(write => one! in write)).toEqual(expected)
        expect(p.url().endsWith(route())).toBe(true)
      }
    } finally { await p.context().close() }
  })

  for (const [width, height] of [[320, 568], [834, 390]] as const) {
    test.skipIf(!behaviour || engine !== 'chromium')(`${theme} ${width}: a second server owns the popover and its actions, not the visible chat`, async () => {
      const p = await f.page({ width, height }, { theme }, { touch: true, ios: true })
      try {
        await safeArea(p, { top: 24, bottom: 20 })
        const { read, notices } = await fixtures(p)
        // A phone on its side is a phone too (breakpoints.ts): its list is behind the menu button.
      if (width < 768 || height < 600) await p.locator('.chat-header .menu').first().tap()
        const target = p.locator('.rail button[aria-label^="Garden"]')
        await target.waitFor()
        const card = await pressIcon(p, target)
        const title = card.locator('.sheet-title')
        expect.soft(await title.isVisible()).toBe(true)
        expect(await title.textContent()).toBe('Garden')
        const r = (await card.boundingBox())!
        expect.soft(r.width).toBe(220)
        expect.soft(r.height).toBeGreaterThanOrEqual(176)
        const icon = (await target.locator('.rail-guild').boundingBox())!
        expect(r.x).toBeGreaterThanOrEqual(icon.x + icon.width)
        expect(r.x + r.width).toBeLessThanOrEqual(width)
        expect(r.y).toBeGreaterThanOrEqual(24)
        expect(r.y + r.height).toBeLessThanOrEqual(height - 20)
        const items = card.getByRole('menuitem')
        expect(await items.allInnerTexts()).toEqual(['Mark As Read', 'Notifications', 'More Options'])
        expect(await items.evaluateAll(els => els.every(el => {
          const rect = el.getBoundingClientRect()
          return rect.height >= 44 && el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
        }))).toBe(true)
        await items.first().tap()
        await expect.poll(() => read.find(write => '204' in write)).toEqual({ '204': '800204', '207': '800207' })
        await pressIcon(p, target)
        await p.getByRole('menuitem', { name: 'Notifications', exact: true }).tap()
        await p.getByRole('menuitemradio', { name: 'Nothing', exact: true }).tap()
        await expect.poll(() => notices).toEqual([other])
        await p.locator('.sheet-layer').waitFor({ state: 'detached' })
        await pressIcon(p, target)
        await p.getByRole('menuitem', { name: 'More Options' }).tap()
        await p.getByRole('menuitem', { name: 'Mark As Read' }).waitFor()
        expect(await p.locator('.sheet-title').last().textContent()).toBe('Garden')
        await p.keyboard.press('Escape')
        await p.locator('.sheet-layer').waitFor({ state: 'detached' })
        expect(p.url().endsWith(route())).toBe(true)
        expect(await target.getAttribute('aria-current')).toBe('false')
      } finally { await p.context().close() }
    }, 40_000)
  }
}
