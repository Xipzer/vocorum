// Add a device on a hub that only its own computer can open: what is missing, then one press, then the code by itself.
// The hub's half is in reach.test.ts. FOLD_SHOTS=after takes a still of each state instead.

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { Reach, Tailscale } from '../src/reach.ts'
import { behaviour, engine, ready, shots, startEmptyFold, stills } from './fold-kit.ts'

let f: Awaited<ReturnType<typeof startEmptyFold>>
beforeAll(async () => { if (ready) f = await startEmptyFold() }, 90_000)
afterAll(async () => { await f?.stop() })

const at = (platform: string, file: string) => ({ platform, file, url: `https://example.com/${file}` })
const FILES = [at('linux-x86_64-deb', 'Vocorum.deb'), at('linux-x86_64-appimage', 'Vocorum.AppImage'), at('darwin-aarch64', 'Vocorum.dmg')]
const MISSING = { is: 'missing', account: null, sign_in: null, phones: [] } satisfies Tailscale, ON = { ...MISSING, is: 'on', account: 'sam@example.com' } satisfies Tailscale
const hub = async (p: Page, first: Partial<Reach> = {}) => {
  const s = { reach: { state: 'here', network: null, again: false, failed: null, browser: 'http://localhost:47100', tailscale: MISSING, ...first } as Reach, posts: 0, codes: 0, away: false, wakes: 'page' as 'page' | 'fails', needs: null as string | null }
  await p.route('**/client/setup/reach', (r) => {
    if (s.away) return r.abort()
    if (r.request().method() === 'PUT') {
      if (s.wakes === 'fails') return r.fulfill({ status: 409, json: { error: 'This computer wants its administrator for that. Run there: sudo tailscale up' } })
      s.reach = { ...s.reach, tailscale: { ...MISSING, is: 'signed-out', sign_in: 'https://login.example.com/a/1' } }
      return r.fulfill({ json: s.reach.tailscale })
    }
    if (r.request().method() === 'POST') { s.posts++; s.reach = { ...s.reach, state: 'opening', failed: null } }
    return r.fulfill({ json: s.reach })
  })
  await p.route('**/client/codes/*', (r) => r.fulfill({ json: { id: 'a', until: Date.now() + 600_000, places: 1, taken: [], open: true } }))
  await p.route('**/client/devices/pair', (r) => {
    s.codes++
    const open = s.reach.state === 'open'
    return r.fulfill({ json: { id: 'a', places: 1, taken: [], needs: s.needs, code: 'ABCDEF', expires_at: Date.now() + 600_000, hub: open ? { name: 'desk.example.ts.net', short: 'desk' } : null, qr: open ? 'https://desk.example.ts.net/#pair=ABCDEF' : null, app_link: 'vocorum://pair?c=ABCDEF', downloads: FILES } })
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

    const press = group(p).getByRole('button', { name: 'Let my devices connect' })
    expect(await press.isDisabled()).toBe(true)
    // Its phone half, before it is here too.
    await group(p).getByRole('img', { name: 'QR code for Tailscale' }).waitFor()
    // Not ours: the code for this hub, which comes after it, has our V.
    expect(await group(p).getByRole('img', { name: 'QR code for Tailscale' }).locator('.v-tile').count()).toBe(0)

    // Installed meanwhile: seen without a press. One press opens its page to sign in; where that is held back its link stands there.
    s.reach = { ...s.reach, tailscale: { ...MISSING, is: 'signed-out' } }
    const signIn = group(p).getByRole('button', { name: 'Sign in to Tailscale' })
    await signIn.waitFor({ timeout: 8_000 })
    s.wakes = 'fails'
    await signIn.click()
    await group(p).getByText('Run there: sudo tailscale up').waitFor()
    s.wakes = 'page'
    await p.context().route('https://login.example.com/**', (r) => r.fulfill({ contentType: 'text/html', body: 'Sign in' }))
    const came = p.context().waitForEvent('page')
    await signIn.click()
    await (await came).waitForURL('https://login.example.com/a/1')
    await group(p).getByRole('link', { name: 'Sign in to Tailscale' }).waitFor()
    expect(await group(p).innerText()).not.toContain('sudo')

    s.reach = { ...s.reach, network: 'tailscale', tailscale: ON }
    await group(p).getByText('Tailscale is on here, as').waitFor({ timeout: 8_000 })
    expect(await group(p).getByText('to get Tailscale there').innerText()).toContain('Sign in as sam@example.com.')
    expect(await press.isEnabled()).toBe(true)
    s.reach = { ...s.reach, tailscale: { ...ON, phones: ['sams-iphone'] } }
    await group(p).getByText('is in Tailscale too').waitFor({ timeout: 8_000 })
    expect(await group(p).getByRole('img').count()).toBe(0)
    // One press is left, and it is the green one.
    expect((await group(p).locator('.button.success').allInnerTexts()).map((t) => t.trim())).toEqual(['Let my devices connect'])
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

test.skipIf(!behaviour)('where the hub gets in by itself nothing is to be installed on its computer', async () => {
  const p = await f.page('desktop')
  try {
    const s = await hub(p, { tailscale: { ...MISSING, own: true } })
    await p.context().route('https://login.example.com/**', (r) => r.fulfill({ contentType: 'text/html', body: 'Sign in' }))
    await f.go(p, '#/settings/add-device')
    const came = p.context().waitForEvent('page')
    await group(p).getByRole('button', { name: 'Sign in to Tailscale' }).click()
    await (await came).waitForURL('https://login.example.com/a/1')
    expect(await group(p).getByRole('link', { name: 'Get Tailscale' }).count()).toBe(0)
    s.reach = { ...s.reach, tailscale: { ...MISSING, own: true, is: 'signed-out', other: 'kim@example.com' } }
    await group(p).getByText('kim@example.com signed in there.').waitFor({ timeout: 8_000 })
    // His network lets nobody in without his yes.
    s.reach = { ...s.reach, tailscale: { ...MISSING, own: true, is: 'signed-out', asks: true, sign_in: 'https://login.example.com/machines' } }
    const yes = group(p).getByRole('link', { name: 'Approve in Tailscale' })
    await yes.waitFor({ timeout: 8_000 })
    expect(await yes.getAttribute('href')).toBe('https://login.example.com/machines')
    // The account that signed in is his too: one press takes it and lets his devices in.
    s.reach = { ...s.reach, tailscale: { ...MISSING, own: true, is: 'signed-out', other: 'kim@example.com', listed: 'vocorum.tail1.ts.net' } }
    await group(p).getByText("Then a code for your phone comes here. The hub's name goes into a public list: vocorum.tail1.ts.net").waitFor({ timeout: 8_000 })
    const asked = p.waitForRequest((r) => r.url().endsWith('/client/setup/reach') && r.method() === 'POST')
    await group(p).getByRole('button', { name: 'Use this account' }).click()
    expect((await asked).postDataJSON()).toEqual({ account: 'kim@example.com' })
    expect(s.posts).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a code that a phone without Tailscale would read says so', async () => {
  const p = await f.page('desktop')
  try {
    const s = await hub(p, { state: 'open' })
    s.needs = 'sam@example.com'
    await f.go(p, '#/settings/add-device')
    await group(p).getByText('Your phone needs Tailscale first, signed in as sam@example.com.').waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!stills)('stills', async () => {
  fs.mkdirSync(shots, { recursive: true })
  for (const size of ['desktop', 'phone'] as const) for (const [name, reach] of [['0-own', { tailscale: { ...MISSING, own: true } }], ['0-own-other', { tailscale: { ...MISSING, own: true, is: 'signed-out', sign_in: 'https://login.example.com/a/1', other: 'kim@example.com', listed: 'vocorum.tail1.ts.net' } }], ['0-own-asks', { tailscale: { ...MISSING, own: true, is: 'signed-out', asks: true, sign_in: 'https://login.example.com/machines' } }], ['0-own-on', { network: 'tailscale', tailscale: { ...ON, own: true, phones: ['sams-iphone'], listed: 'vocorum.tail1.ts.net' } }], ['1-missing', {}], ['2-signed-out', { tailscale: { ...MISSING, is: 'signed-out' } }], ['3-on', { network: 'tailscale', tailscale: ON }], ['4-phone', { network: 'tailscale', tailscale: { ...ON, phones: ['sams-iphone'] }, again: true }], ['5-opening', { network: 'tailscale', state: 'opening', tailscale: { ...ON, phones: ['sams-iphone'] } }], ['6-failed', { network: 'tailscale', failed: 'openssl is missing. Install it first.', tailscale: { ...ON, phones: ['sams-iphone'] } }], ['7-wireguard', { network: 'wireguard', tailscale: null }]] as Array<[string, Partial<Reach>]>) {
    const p = await f.page(size, { theme: 'dark' })
    await hub(p, reach)
    await f.go(p, '#/settings/add-device')
    await p.locator('.settings-layer').locator('.settings-add-actions, .reach-steps').first().waitFor()
    await p.waitForTimeout(700)
    await p.locator('.settings-layer').scrollIntoViewIfNeeded()
    await p.screenshot({ path: path.join(shots, `reach-${name}-${size}.png`) })
    await p.context().close()
  }
}, 120_000)
