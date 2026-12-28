// Add a device on a hub that only its own computer can open: what is missing, then one press, then the code by itself.
// The hub's half is in reach.test.ts. FOLD_SHOTS=after takes a still of each state instead.

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { Reach } from '../src/reach.ts'
import { behaviour, engine, ready, shots, startEmptyFold, stills } from './fold-kit.ts'

let f: Awaited<ReturnType<typeof startEmptyFold>>
beforeAll(async () => { if (ready) f = await startEmptyFold() }, 90_000)
afterAll(async () => { await f?.stop() })

const at = (platform: string, file: string) => ({ platform, file, url: `https://example.com/${file}` })
const FILES = [at('linux-x86_64-deb', 'Vocorum.deb'), at('linux-x86_64-appimage', 'Vocorum.AppImage'), at('darwin-aarch64', 'Vocorum.dmg')]
const hub = async (p: Page, first: Partial<Reach> = {}) => {
  const s = { reach: { state: 'here', network: null, again: false, failed: null, browser: 'http://localhost:47100', ...first } as Reach, posts: 0, codes: 0, away: false }
  await p.route('**/client/setup/reach', (r) => {
    if (s.away) return r.abort()
    if (r.request().method() === 'POST') { s.posts++; s.reach = { ...s.reach, state: 'opening', failed: null } }
    return r.fulfill({ json: s.reach })
  })
  await p.route('**/client/codes/*', (r) => r.fulfill({ json: { id: 'a', until: Date.now() + 600_000, places: 1, taken: [], open: true } }))
  await p.route('**/client/devices/pair', (r) => {
    s.codes++
    const open = s.reach.state === 'open'
    return r.fulfill({ json: { id: 'a', places: 1, taken: [], code: 'ABCDEF', expires_at: Date.now() + 600_000, hub: open ? { name: 'desk.example.ts.net', short: 'desk' } : null, qr: open ? 'https://desk.example.ts.net/#pair=ABCDEF' : null, app_link: 'vocorum://pair?c=ABCDEF', downloads: FILES } })
  })
  return s
}
const group = (p: Page) => p.locator('.settings-layer .settings-group').filter({ has: p.getByRole('heading', { name: 'Add a device' }) })

test.skipIf(!behaviour)('the private network, one press, and the code comes by itself', async () => {
  const p = await f.page('desktop')
  try {
    const s = await hub(p)
    await f.go(p, '#/settings/add-device')
    const get = group(p).getByRole('link', { name: 'Get Tailscale' })
    await get.waitFor()
    expect(await get.getAttribute('href')).toBe('https://tailscale.com/download')
    // The app for this computer needs none of that: it stands first, and is what is green.
    const file = group(p).locator('.settings-add-app .button').first(), top = (l: typeof get) => l.boundingBox().then((b) => b!.y)
    const stood = await top(file)
    // What the second file of a Linux computer takes beside it: small, under both.
    if (engine === 'chromium') {
      expect(await group(p).locator('.settings-add-app .button').allInnerTexts()).toEqual(['Linux, .deb', 'Linux, AppImage'])
      const [first, second] = await group(p).locator('.settings-add-app > p').evaluateAll((all) => all.map((el) => [el.textContent, getComputedStyle(el).color]))
      expect(second![0]).toBe('With the AppImage, copy the link and paste it under Enter code in the app.')
      expect(second![1]).not.toBe(first![1])
    }
    expect(stood).toBeLessThan(await top(get))
    expect(await group(p).locator('.button.success').allInnerTexts()).toEqual([await file.innerText()])

    // Installed meanwhile: seen without a press.
    s.reach = { ...s.reach, network: 'tailscale' }
    const press = group(p).getByRole('button', { name: 'Let my devices connect' })
    await press.waitFor({ timeout: 8_000 })
    expect(s.posts).toBe(0)
    expect(await top(file), 'what comes for the other devices moves nothing over it').toBe(stood)

    s.reach = { ...s.reach, failed: 'openssl is missing.' }
    await expect.poll(() => group(p).innerText(), { timeout: 8_000 }).toContain('openssl is missing.')
    const air = await group(p).locator('.settings-feedback').evaluate((el) => el.getBoundingClientRect().top - el.previousElementSibling!.getBoundingClientRect().bottom)
    expect(air).toBe(12)

    await press.click()
    await expect.poll(() => press.isDisabled()).toBe(true)
    expect(await group(p).innerText()).not.toContain('openssl is missing.')
    // It starts again on the way: no answer for a while is no failure.
    s.away = true
    await p.waitForTimeout(3_500)
    expect(await press.isDisabled()).toBe(true)
    expect(await group(p).locator('.settings-feedback').count()).toBe(0)
    Object.assign(s, { away: false, reach: { ...s.reach, state: 'open' } })
    await group(p).locator('.settings-add-code').waitFor({ timeout: 8_000 })
    expect(await group(p).innerText()).toContain('Hub: desk')
    expect([s.posts, s.codes]).toEqual([1, 2])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the app on this computer would lose its own sign-in with it, so it opens the browser there', async () => {
  const p = await f.page('desktop', {}, { windows: true })
  try {
    await hub(p, { network: 'tailscale' })
    await f.go(p, '#/settings/add-device')
    const open = group(p).getByRole('link', { name: 'Open in browser' })
    await open.waitFor()
    expect(await open.getAttribute('href')).toBe('http://localhost:47100/#/settings/add-device')
    expect(await group(p).getByRole('button', { name: 'Let my devices connect' }).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!stills)('stills', async () => {
  fs.mkdirSync(shots, { recursive: true })
  for (const size of ['desktop', 'phone'] as const) for (const [name, reach] of [['network-missing', {}], ['network', { network: 'tailscale', again: true }], ['opening', { network: 'tailscale', state: 'opening' }], ['failed', { network: 'tailscale', failed: 'openssl is missing. Install it first: sudo apt install openssl' }], ['code', { state: 'open' }]] as Array<[string, Partial<Reach>]>) {
    const p = await f.page(size)
    await hub(p, reach)
    await f.go(p, '#/settings/add-device')
    await group(p).locator('.settings-add-actions').first().waitFor()
    await p.waitForTimeout(700)
    await group(p).scrollIntoViewIfNeeded()
    await p.screenshot({ path: path.join(shots, `reach-${name}-${size}.png`) })
    await p.context().close()
  }
}, 120_000)
