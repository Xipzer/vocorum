import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, IOS_APP_FEATURES, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice, rewriteState } from './helpers.ts'
import icons from '../web/src/app-icons.json' with { type: 'json' }

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const home = (p: Page) => p.locator('.rail-item[aria-label="Direct Messages"]')
const artwork = (p: Page) => home(p).evaluate(el => {
  const img = el.querySelector('img')
  return img?.naturalWidth ? img.getAttribute('src') : null
})
const picker = async (p: Page) => {
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('button', { name: 'User settings' }).or(p.locator('.profile-dock button')).click()
  await p.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: /Appearance/ }).first().click()
  const group = p.getByRole('radiogroup', { name: 'App icon' })
  await group.waitFor()
  return group
}

const location = (p: Page, name: 'In app' | 'On device') => p.getByRole('radiogroup', { name: 'Icon location' }).getByRole('radio', { name }).click()
// Glass is iOS's to draw: the Home Screen has it, our own button does not.
const ids = icons.map(i => i.id), own = icons.filter(i => !('only' in i)).map(i => i.id)
const legacy = ['vocorum', 'pink', 'blurple', 'cyan', 'paper', 'onyx']
const checked = (p: Page) => p.locator('input[name="app-icon"]:checked').inputValue()
const choices = (p: Page) => p.locator('input[name="app-icon"]').evaluateAll(inputs => inputs.map(i => (i as HTMLInputElement).value))
const saved = (p: Page) => p.evaluate(() => [localStorage.getItem('homeIcon'), localStorage.getItem('appIcon')])

for (const device of ['windows', 'tablet', 'phone', 'old iOS', 'unsupported'] as const)
  test.skipIf(!behaviour)(`${device}: Home stays independent through device confirmation, remount and rollback`, async () => {
    const old = device === 'old iOS'
    const phone = device === 'phone' || old
    const touch = device === 'tablet' || phone
    const p = await f.page(device === 'tablet' ? { width: 1024, height: 900 } : phone ? 'phone' : 'desktop',
      { appIcon: 'paper', theme: touch ? 'dark' : 'vocorum' }, touch ? { touch, ios: [...IOS_APP_FEATURES, 'app-icon'] } : { windows: true })
    try {
      if (!touch) await p.route('**/app/info', r => r.fulfill({ json: { platform: 'windows', version: '0.2.80', paired: true, signedOut: false, origin: f.origin, features: device === 'unsupported' ? [] : ['app-icon'] } }))
      const supported = old ? legacy : touch ? ids : ['pink-satin', 'cyan', 'mercury', 'onyx', 'blurple-glass', 'future']
      let current = device === 'tablet' ? 'blurple-satin' : 'onyx', reads = 0
      const writes: string[] = []
      const replies: ((ok: boolean) => void)[] = []
      await p.exposeFunction('iconCommand', async (cmd: string, id: string) => {
        if (cmd === 'app_icons') {
          reads++
          return { current, choices: supported, scope: touch ? 'home' : 'running' }
        }
        writes.push(id)
        if (!await new Promise<boolean>(resolve => replies.push(resolve))) throw new Error('Declined')
        current = id
        return { current }
      })
      await p.addInitScript(`(() => {
        const bridge = window.__TAURI_INTERNALS__, base = bridge.invoke
        bridge.invoke = (cmd, args) => cmd === 'app_icons' || cmd === 'set_app_icon'
          ? window.iconCommand(cmd, args?.id) : base(cmd, args)
      })()`)
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (phone) await p.getByRole('button', { name: 'Channels' }).first().tap()
      await home(p).waitFor()
      const unsupported = device === 'unsupported'
      await home(p).locator('.rail-home svg').waitFor()
      expect(await home(p).locator('.rail-home svg').evaluate(el => el.getBoundingClientRect().width)).toBe(touch ? 48 : 40)
      if (process.env['DM_ICON_SHOTS']) await home(p).screenshot({ path: `${process.env['DM_ICON_SHOTS']}/${device}.png` })
      const group = await picker(p)
      expect(await choices(p)).toEqual(['theme', ...own])
      expect(await checked(p)).toBe('theme')
      expect(await group.locator('.home-mark').evaluate(el => [el.clientWidth, el.clientHeight])).toEqual([56, 56])
      if (process.env['DM_ICON_SHOTS']) await group.locator('..').screenshot({ path: `${process.env['DM_ICON_SHOTS']}/${device}-picker.png` })
      await group.getByText('Mercury', { exact: true }).click()
      await expect.poll(() => artwork(p)).toBe('/icons/mercury.svg')
      expect(await saved(p)).toEqual(['mercury', 'paper'])
      await location(p, 'On device')
      expect(writes).toEqual([])
      if (unsupported) {
        expect(await choices(p)).toEqual([])
        expect(reads).toBe(0)
        return
      }
      expect(await checked(p)).toBe(current)
      expect(await choices(p)).toEqual((touch ? ids : own).filter(id => supported.includes(id)))
      await group.getByText('Cyan', { exact: true }).click()
      const last = old ? 'pink' : 'pink-satin'
      await group.getByText(old ? 'Pink' : 'Pink Satin', { exact: true }).click()
      await expect.poll(() => artwork(p)).toBe('/icons/mercury.svg')
      expect(writes).toEqual(['cyan'])
      await location(p, 'In app')
      expect(await checked(p)).toBe('mercury')
      await group.getByText('Onyx Satin', { exact: true }).click()
      await expect.poll(() => artwork(p)).toBe('/icons/onyx-satin.svg')
      if (!touch) {
        await p.keyboard.press('Escape')
        await group.waitFor({ state: 'detached' })
        await picker(p)
        expect(await checked(p)).toBe('onyx-satin')
      }
      await location(p, 'On device')
      expect(await checked(p)).toBe(last)
      replies.shift()!(true)
      await expect.poll(() => writes.length).toBe(2)
      expect(await artwork(p)).toBe('/icons/onyx-satin.svg')
      replies.shift()!(false)
      await expect.poll(() => checked(p)).toBe('cyan')
      expect(writes).toEqual(['cyan', last])
      expect(reads).toBe(1)
      expect(await saved(p)).toEqual(['onyx-satin', 'paper'])
      await p.reload()
      await expect.poll(() => artwork(p)).toBe('/icons/onyx-satin.svg')
      await expect.poll(() => reads).toBe(2)
      expect(current).toBe('cyan')
      expect(writes).toEqual(['cyan', last])
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('browser: a full icon on Home, the small cut in the tab, and distinct unread and selected indicators', async () => {
  const owner = await pairedDevice(f.hub, 'reader')
  const invite = await owner.json(`/client/guilds/${f.hub.options.config.guildId}/invites`, { method: 'POST', json: { username: 'rowan' } })
  const dm = await owner.json('/client/dms', { method: 'POST', json: { user_id: invite.user.id } })
  await owner.json(`/client/channels/${dm.id}/messages`, { method: 'POST', json: { content: 'Unread' } })
  const p = await f.page('desktop')
  try {
    await rewriteState(p, s => ({ ...s, read: { ...s.read, [dm.id]: '1' } }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.rail .rail-dm').waitFor()
    const group = await picker(p)
    await group.getByText('Paper Satin', { exact: true }).click()
    await expect.poll(() => artwork(p)).toBe('/icons/paper-satin.svg')
    const tab = () => p.locator('link[rel="icon"]').getAttribute('href')
    expect(await tab()).toBe('/favicon.svg')
    await location(p, 'On device')
    expect(await checked(p)).toBe('blurple-satin')
    await group.getByText('Onyx', { exact: true }).click()
    expect(await tab()).toBe('/icons/small/onyx.svg')
    expect(await saved(p)).toEqual(['paper-satin', 'onyx'])
    await p.reload()
    await expect.poll(() => artwork(p)).toBe('/icons/paper-satin.svg')
    expect(await tab()).toBe('/icons/small/onyx.svg')
    await p.mouse.move(600, 300)
    const pip = () => home(p).locator('.rail-pip').evaluate(el => {
      const box = el.getBoundingClientRect()
      return box.height > 0 && box.right < el.nextElementSibling!.getBoundingClientRect().left
        ? Number(getComputedStyle(el).getPropertyValue('--pill')) : 0
    })
    await p.locator('.rail-item.unread .rail-home').waitFor()
    const unread = await pip()
    expect(unread).toBeGreaterThan(0)
    await home(p).click()
    await p.locator('.rail-item.active .rail-home').waitFor()
    expect(await pip()).toBeGreaterThan(unread)
    expect(await artwork(p)).toBe('/icons/paper-satin.svg')
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`${size} browser: legacy tab choice, independent storage and reset`, async () => {
  const p = await f.page(size, { appIcon: 'onyx-liquid', homeIcon: 'unknown' })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
    await home(p).locator('svg').waitFor()
    const group = await picker(p)
    const tab = () => p.locator('link[rel="icon"]').getAttribute('href')
    expect(await tab()).toBe('/icons/small/onyx-satin.svg')
    expect(await checked(p)).toBe('theme')
    await group.getByText('Cyan', { exact: true }).click()
    expect(await saved(p)).toEqual(['cyan', 'onyx-liquid'])
    await group.getByText('Theme', { exact: true }).click()
    expect(await saved(p)).toEqual([null, 'onyx-liquid'])
    const other = await p.context().newPage()
    await other.goto(`${f.origin}/favicon.svg`)
    await other.evaluate(() => localStorage.setItem('homeIcon', 'pink'))
    await expect.poll(() => artwork(p)).toBe('/icons/pink.svg')
    expect(await tab()).toBe('/icons/small/onyx-satin.svg')
    await other.evaluate(() => localStorage.removeItem('appIcon'))
    await expect.poll(tab).toBe('/favicon.svg')
    expect(await checked(p)).toBe('pink')
    await other.evaluate(() => localStorage.removeItem('homeIcon'))
    await expect.poll(() => checked(p)).toBe('theme')
    expect(await home(p).locator('img').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a blocked icon save preserves both confirmed choices', async () => {
  const p = await f.page('desktop', { homeIcon: 'mercury', appIcon: 'onyx' })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const group = await picker(p)
    await p.evaluate(() => {
      const set = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key === 'homeIcon' || key === 'appIcon') throw new DOMException('Full', 'QuotaExceededError')
        set.call(this, key, value)
      }
    })
    await group.getByText('Paper', { exact: true }).click()
    expect(await checked(p)).toBe('mercury')
    await location(p, 'On device')
    await group.getByText('Cyan', { exact: true }).click()
    expect(await checked(p)).toBe('onyx')
    expect(await saved(p)).toEqual(['mercury', 'onyx'])
    expect(await artwork(p)).toBe('/icons/mercury.svg')
    expect(await p.locator('link[rel="icon"]').getAttribute('href')).toBe('/icons/small/onyx.svg')
  } finally { await p.context().close() }
}, 60_000)
