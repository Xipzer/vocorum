import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, IOS_APP_FEATURES, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice, rewriteState } from './helpers.ts'
import icons from '../web/src/app-icons.json' with { type: 'json' }

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const home = (p: Page) => p.locator('.rail-item[aria-label="Direct messages"]')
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

// The shell owns the choice. Deliberately seed an unrelated browser choice.
for (const device of ['windows', 'tablet', 'phone', 'unsupported'] as const)
  test.skipIf(!behaviour)(`${device}: Direct Messages shows the device icon before Settings, then follows the picker`, async () => {
    const touch = device === 'tablet' || device === 'phone'
    const p = await f.page(device === 'tablet' ? { width: 1024, height: 900 } : device === 'phone' ? 'phone' : 'desktop',
      { appIcon: 'paper', theme: touch ? 'dark' : 'vocorum' }, touch ? { touch, ios: [...IOS_APP_FEATURES, 'app-icon'] } : { windows: true })
    try {
      if (!touch) await p.route('**/app/info', r => r.fulfill({ json: { platform: 'windows', version: '0.2.80', paired: true, signedOut: false, origin: f.origin, features: device === 'unsupported' ? [] : ['app-icon'] } }))
      let current = 'pink-satin', reads = 0
      const writes: string[] = []
      const replies: ((ok: boolean) => void)[] = []
      await p.exposeFunction('iconCommand', async (cmd: string, id: string) => {
        if (cmd === 'app_icons') {
          reads++
          return { current, choices: ['pink-satin', 'cyan', 'mercury'], scope: touch ? 'home' : 'running' }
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
      if (device === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await home(p).waitFor()
      const unsupported = device === 'unsupported'
      await expect.poll(() => artwork(p)).toBe(`/icons/${unsupported ? icons[0]!.id : current}.svg`)
      if (process.env['DM_ICON_SHOTS']) await home(p).screenshot({ path: `${process.env['DM_ICON_SHOTS']}/${device}.png` })
      const group = await picker(p)
      if (unsupported) {
        expect(await group.locator('input:enabled').count()).toBe(0)
        expect(reads).toBe(0)
        return
      }
      expect(await group.locator('input:checked').inputValue()).toBe(current)
      expect(await group.locator('input').count()).toBe(3)
      await group.getByText('Cyan', { exact: true }).click()
      await expect.poll(() => artwork(p)).toBe('/icons/cyan.svg')
      await group.getByText('Mercury', { exact: true }).click()
      await expect.poll(() => artwork(p)).toBe('/icons/mercury.svg')
      expect(writes).toEqual(['cyan'])
      if (!touch) {
        await p.keyboard.press('Escape')
        await group.waitFor({ state: 'detached' })
        await picker(p)
      }
      expect(await group.locator('input:checked').inputValue()).toBe('mercury')
      replies.shift()!(true)
      await expect.poll(() => writes.length).toBe(2)
      expect(await artwork(p)).toBe('/icons/mercury.svg')
      replies.shift()!(false)
      await expect.poll(() => artwork(p)).toBe('/icons/cyan.svg')
      expect(await group.locator('input:checked').inputValue()).toBe('cyan')
      expect(writes).toEqual(['cyan', 'mercury'])
      expect(reads).toBe(1)
      expect(await p.evaluate(() => localStorage.getItem('appIcon'))).toBe('paper')
      await p.reload()
      await expect.poll(() => artwork(p)).toBe('/icons/cyan.svg')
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
    expect(await p.locator('link[rel="icon"]').getAttribute('href')).toBe('/icons/small/paper-satin.svg')
    await p.reload()
    await expect.poll(() => artwork(p)).toBe('/icons/paper-satin.svg')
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
