// Settings in the built PWA (headless Chromium): open from the user panel, set the
// server's notification default, rename yourself, create a channel, edit its topic
// and delete it, close with Esc. Screenshots of every section (1440x900 at 2x and a
// phone, in a browser's window and as the iPhone app) go to $HUB_SCREENSHOTS.
// Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core'
import { LOGIN, startTestHub, visit, vocorumLook, wholeState } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'
import { atRest, iosApp, IOS_USER_AGENT, MODES, overlayOn } from './fold-kit.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')

function findChromium(): string | undefined {
  if (process.env['PLAYWRIGHT_CHROMIUM']) return process.env['PLAYWRIGHT_CHROMIUM']
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const dirs = fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])) : []
  for (const dir of dirs) {
    const bin = path.join(cache, dir, 'chrome-linux64/chrome')
    if (fs.existsSync(bin)) return bin
  }
  return undefined
}

const executablePath = findChromium()
const ready = fs.existsSync(path.join(webDir, 'index.html')) && executablePath

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let context: BrowserContext
let page: Page
let origin: string

beforeAll(async () => {
  if (!ready) return
  fs.mkdirSync(shots, { recursive: true })
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  browser = await chromium.launch({ executablePath })
  context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
  await vocorumLook(context)
  page = await context.newPage()
  // Reloads of the state land late, as on a busy machine: changes made meanwhile must stay.
  let loads = 0
  await page.route('**/client/state', async (r) => {
    const res = await wholeState(r)
    if (++loads > 1) await new Promise((ok) => setTimeout(ok, 800))
    await r.fulfill({ response: res })
  })
  page.setDefaultTimeout(8_000)
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  origin = `http://localhost:${hub.port}`
  await page.goto(origin)
  await page.getByLabel('Pairing code').fill(await hub.store.createPairing('chromium'))
  await page.getByText('Pair this device').click()
  await page.locator('.sidebar .channel', { hasText: 'kimaki' }).first().waitFor()
}, 90_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

const dialog = (p: Page, name = 'Settings') => p.getByRole('dialog', { name })
const openSettings = async (p: Page) => {
  // A press while a closed page is still on its way out is that page's.
  await atRest(p)
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  // A computer's Settings opens a menu with User settings; a phone's opens his profile sheet, whose dock holds Settings.
  await p.getByRole('button', { name: 'User settings' }).or(p.locator('.profile-dock button')).click()
  await dialog(p).waitFor()
}
// Server settings are their own full-screen layer, opened from the server menu.
const openServerSettings = async (p: Page) => {
  if (await dialog(p).count()) {
    await p.keyboard.press('Escape')
    await dialog(p).waitFor({ state: 'detached' })
  }
  // No hand is as quick as this: a menu opened while the last window fades takes no press yet.
  await p.locator('.settings-scrim, .settings-layer').first().waitFor({ state: 'detached' })
  await p.locator('.side-title').click()
  await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
  await dialog(p, 'Server Settings').waitFor()
}
// A button's fill against the token it should wear, in the Vocorum theme and in Dark (buttons ease
// their fill, so each theme is polled).
async function expectFill(p: Page, button: Locator, value: string) {
  await p.mouse.move(1, 1)
  for (const theme of ['vocorum', 'dark']) {
    await p.evaluate((th) => { if (th === 'dark') document.documentElement.dataset['theme'] = 'dark'; else delete document.documentElement.dataset['theme'] }, theme)
    await expect.poll(() => button.evaluate((el, value) => {
      const probe = document.createElement('div')
      probe.style.background = value
      el.parentElement!.append(probe)
      const pair = [getComputedStyle(el).backgroundColor, getComputedStyle(probe).backgroundColor]
      probe.remove()
      return pair[0] === pair[1] ? 'same' : pair.join(' vs ')
    }, value), { message: `${theme}: ${value}` }).toBe('same')
  }
  await p.evaluate(() => delete document.documentElement.dataset['theme'])
}

const notificationsState = (p: Page) => p.evaluate(() => fetch('/client/notifications').then((r) => r.json()))

test.skipIf(!ready)('settings: a delayed save keeps newer typing and closes with one write per edit', async () => {
  for (const theme of ['dark', 'vocorum']) {
    await page.evaluate((name) => { if (name === 'dark') document.documentElement.dataset['theme'] = name; else delete document.documentElement.dataset['theme'] }, theme)
    await openSettings(page)
    const field = dialog(page).getByRole('textbox', { name: 'Display name' })
    const writes: string[] = []
    const gate = Promise.withResolvers<void>()
    await page.route('**/client/me', async (route) => {
      if (route.request().method() !== 'PATCH') return route.continue()
      writes.push(route.request().postDataJSON().global_name)
      await gate.promise
      await route.continue()
    })
    const first = `First ${theme}`
    const last = `Last ${theme}`
    await field.fill(first)
    await field.press('Enter')
    await expect.poll(() => writes.length).toBe(1)
    await field.fill(last)
    const reply = page.waitForResponse('**/client/me')
    gate.resolve()
    await (await reply).finished()
    await dialog(page).locator('[data-save]:disabled').waitFor({ state: 'hidden' })
    await page.screenshot({ path: path.join(shots, `pending-name-${theme}.png`) })
    expect.soft(await field.inputValue()).toBe(last)
    await field.fill(last)
    const committed = page.waitForResponse(r => r.request().method() === 'PATCH' && new URL(r.url()).pathname === '/client/me' && r.request().postDataJSON().global_name === last)
    await field.press('Escape')
    await dialog(page).waitFor({ state: 'detached' })
    await openSettings(page)
    await expect.poll(() => field.inputValue()).toBe(last)
    // Reopening can recover the edit from memory before the request arrives.
    // Require the hub to confirm the exact value as well as showing it locally.
    const saved = await committed
    expect(saved.ok()).toBe(true)
    expect((await saved.json()).user.global_name).toBe(last)
    expect.soft(writes).toEqual([first, last])
    await page.unroute('**/client/me')
    await page.keyboard.press('Escape')
  }
})

test.skipIf(!ready)('settings: server notification default, Esc closes', async () => {
  await openSettings(page)
  // Focus moves into the layer, on the current section.
  expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('My Account')
  await dialog(page).getByRole('button', { name: 'Notifications', exact: true }).click()
  await dialog(page).getByRole('heading', { name: 'Notifications' }).waitFor()
  await dialog(page).getByRole('radiogroup', { name: 'Server default' }).getByText('All messages').click()
  await expect.poll(async () => (await notificationsState(page)).settings[t.config.guildId]?.level).toBe('all')
  await expect.poll(() => dialog(page).getByRole('radio', { name: /All Messages/ }).isChecked()).toBe(true)
  await page.keyboard.press('Escape')
  await dialog(page).waitFor({ state: 'detached' })
  // The app behind is usable again.
  expect(await page.evaluate(() => document.getElementById('root')?.hasAttribute('aria-hidden'))).toBe(false)
})

test.skipIf(!ready)('settings: a secret is added by name, shown only after the passkey, and removed', async () => {
  await openSettings(page)
  await dialog(page).getByRole('button', { name: 'Secrets', exact: true }).click()
  await dialog(page).getByRole('heading', { name: 'Secrets' }).waitFor()
  await dialog(page).getByText('No secrets yet.').waitFor()
  await dialog(page).getByLabel('Name').fill('github token')
  await dialog(page).getByLabel('Value', { exact: true }).fill('ghp_settingsTestValue42')
  await dialog(page).getByRole('button', { name: 'Add', exact: true }).click()
  const row = dialog(page).locator('.settings-secret', { hasText: 'GITHUB_TOKEN' })
  await row.waitFor()
  await expect(row.textContent()).resolves.toContain('Never used')
  // The value is not on the page until the passkey says so (the virtual authenticator here).
  await expect(dialog(page).textContent()).resolves.not.toContain('ghp_settingsTestValue42')
  await row.getByRole('button', { name: 'Show' }).click()
  await row.getByText('ghp_settingsTestValue42').waitFor()
  await row.getByRole('button', { name: 'Hide' }).click()
  await expect.poll(() => row.textContent()).not.toContain('ghp_settingsTestValue42')
  await row.getByRole('button', { name: 'Remove' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click()
  await dialog(page).getByText('No secrets yet.').waitFor()
  await page.keyboard.press('Escape')
  await dialog(page).waitFor({ state: 'detached' })
})

test.skipIf(!ready)('settings: the Dark theme gives the chat Discord’s colour, survives a reload, and Vocorum comes back', async () => {
  await page.locator('.sidebar .channel', { hasText: 'kimaki' }).first().click()
  await page.locator('section.chat .chat-header').waitFor()
  const chat = () => page.locator('section.chat:has(.chat-header)').first().evaluate((e) => getComputedStyle(e).backgroundColor)
  const vocorum = 'rgb(13, 13, 16)'
  await expect.poll(chat).toBe(vocorum)
  await openSettings(page)
  await dialog(page).getByRole('button', { name: 'Appearance', exact: true }).click()
  const themes = dialog(page).getByRole('radiogroup', { name: 'Theme' })
  await expect.poll(() => themes.getByRole('radio', { name: 'Vocorum' }).isChecked()).toBe(true)
  await themes.locator('label', { has: page.getByRole('radio', { name: 'Dark', exact: true }) }).click()
  await expect.poll(() => themes.getByRole('radio', { name: 'Dark' }).isChecked()).toBe(true)
  // The accent is its own choice in every theme; with none made, Dark's is Discord's.
  expect(await dialog(page).getByRole('radiogroup', { name: 'Accent colour' }).getByRole('radio', { name: 'Blurple' }).getAttribute('aria-checked')).toBe('true')
  await page.keyboard.press('Escape')
  await dialog(page).waitFor({ state: 'detached' })
  await expect.poll(chat).toBe('rgb(26, 26, 30)')

  await page.reload()
  await page.locator('section.chat .chat-header').waitFor()
  expect(await page.evaluate(() => document.documentElement.dataset['theme'])).toBe('dark')
  await expect.poll(chat).toBe('rgb(26, 26, 30)')
  // Applied before any app script runs: with the bundle blocked, the page is already Dark.
  const bare = await context.newPage()
  await bare.route('**/assets/*.js', (r) => r.abort())
  await bare.goto(origin)
  expect(await bare.evaluate(() => [document.documentElement.dataset['theme'], getComputedStyle(document.getElementById('root')!).backgroundColor])).toEqual(['dark', 'rgb(18, 18, 20)'])
  await bare.close()

  await openSettings(page)
  await dialog(page).getByRole('button', { name: 'Appearance', exact: true }).click()
  await dialog(page).getByRole('radiogroup', { name: 'Theme' }).locator('label', { has: page.getByRole('radio', { name: 'Vocorum', exact: true }) }).click()
  await dialog(page).getByRole('radiogroup', { name: 'Accent colour' }).waitFor()
  await page.keyboard.press('Escape')
  await dialog(page).waitFor({ state: 'detached' })
  expect(await page.evaluate(() => document.documentElement.dataset['theme'])).toBeUndefined()
  await expect.poll(chat).toBe(vocorum)
  await page.reload()
  await page.locator('section.chat .chat-header').waitFor()
  await expect.poll(chat).toBe(vocorum)
})

test.skipIf(!ready)('settings: display name, then a channel created, edited and deleted', async () => {
  await openSettings(page)
  await dialog(page).getByRole('textbox', { name: 'Display name' }).fill('Captain')
  // Save goes: the green of a success button, never the accent, in both themes.
  await expectFill(page, dialog(page).getByRole('button', { name: 'Save' }), 'var(--success-button)')
  await dialog(page).getByRole('button', { name: 'Save' }).click()
  await page.locator('.user-panel-name', { hasText: 'Captain' }).waitFor()
  await dialog(page).locator('.settings-profile-name', { hasText: 'Captain' }).waitFor()

  await openServerSettings(page)
  await dialog(page).getByRole('button', { name: 'Channels', exact: true }).click()
  await dialog(page).getByRole('button', { name: 'Create Channel' }).click()
  const create = page.getByRole('dialog', { name: 'Create Channel' })
  await create.getByRole('textbox', { name: 'Channel Name' }).fill('Release Notes')
  await create.getByRole('combobox', { name: 'Category' }).selectOption({ label: 'workstation' })
  await create.getByRole('button', { name: 'Create Channel' }).click()
  await page.locator('.sidebar .channel', { hasText: 'release-notes' }).waitFor()

  // Edit opens the channel's own settings.
  await dialog(page).getByRole('button', { name: 'Edit release-notes' }).click()
  const channel = dialog(page, 'Channel Settings')
  await channel.waitFor()
  await channel.getByRole('textbox', { name: 'Topic' }).fill('What shipped, per version')
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname.endsWith('/settings'))
  await channel.getByRole('button', { name: 'Save' }).click()
  expect((await saved).ok()).toBe(true)
  expect((await state(page)).channels.find((c: { name: string }) => c.name === 'release-notes')?.topic).toBe('What shipped, per version')

  await channel.getByRole('button', { name: 'Delete Channel' }).click()
  const remove = channel.getByRole('button', { name: 'Delete Channel' }).last()
  expect(await remove.isDisabled()).toBe(true)
  await channel.getByRole('textbox', { name: 'Type the channel name to confirm' }).fill('release-notes')
  await remove.click()
  await channel.waitFor({ state: 'detached' })
  await page.locator('.sidebar .channel', { hasText: 'release-notes' }).waitFor({ state: 'detached' })
  expect((await state(page)).channels.some((c: { name: string }) => c.name === 'release-notes')).toBe(false)
})

test.skipIf(!ready)('settings: user settings are a centred dialog, server settings stay full-screen', async () => {
  const box = (sel: string) => page.locator(sel).first().evaluate((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round) })
  await openSettings(page)
  const user = dialog(page, 'User settings')
  await user.waitFor()
  // 40px clear of the window at 1280x800, a 252px nav and a 48px header naming the page.
  await expect.poll(() => box('.settings-layer')).toEqual([40, 40, 1200, 720])
  expect(await box('.settings-side')).toEqual([41, 41, 252, 718])
  expect(await box('.settings-head')).toEqual([293, 41, 946, 49])
  await user.locator('.settings-head').getByRole('heading', { name: 'My Account' }).waitFor()
  // Only the user's sections; the server's live in their own layer.
  await expect(user.getByRole('button', { name: 'Channels', exact: true }).count()).resolves.toBe(0)
  await user.getByRole('button', { name: 'Appearance', exact: true }).click()
  await user.locator('.settings-head').getByRole('heading', { name: 'Appearance' }).waitFor()
  // A click on the dimmed app closes it, after its closing fade.
  await page.evaluate(() => {
    const scrim = document.querySelector('.settings-scrim')!
    new MutationObserver(() => { if (scrim.hasAttribute('data-leaving')) (window as unknown as { faded: boolean }).faded = true }).observe(scrim, { attributes: true })
  })
  await page.mouse.click(10, 400)
  await expect.poll(() => page.evaluate(() => (window as unknown as { faded?: boolean }).faded === true)).toBe(true)
  await user.waitFor({ state: 'detached' })
  expect(await page.evaluate(() => document.getElementById('root')?.hasAttribute('aria-hidden'))).toBe(false)

  await openServerSettings(page)
  await expect.poll(() => box('.settings-layer')).toEqual([0, 0, 1280, 800])
  await expect(page.locator('.settings-scrim').count()).resolves.toBe(0)
  await expect(dialog(page, 'Server Settings').getByRole('button', { name: 'My Account', exact: true }).count()).resolves.toBe(0)
  await page.keyboard.press('Escape')
  await dialog(page, 'Server Settings').waitFor({ state: 'detached' })
})

test.skipIf(!ready)("settings: with the hub out of reach its pill waits at the foot of full-screen settings, clear of the page's title", async () => {
  // A window of the same device whose events socket never holds, nor its questions whether the hub is there (line-back.ts).
  const q = await context.newPage()
  try {
    await q.routeWebSocket(/client\/events/, (ws) => ws.close())
    await q.route('**/client/auth/status', (r) => (r.request().method() === 'HEAD' ? r.abort() : r.fallback()))
    await visit(q, `${origin}/#/c/${demo.kimaki.id}`)
    await q.locator('.message').last().waitFor()
    const pill = q.locator('.offline-notice', { hasText: 'Couldn’t connect to the hub' })
    await pill.waitFor({ timeout: 8000 })
    // In the chat it sits 8px under the 49px header, once it has come in.
    await expect.poll(async () => Math.round((await pill.boundingBox())!.y)).toBe(57)
    await openServerSettings(q)
    await dialog(q, 'Server Settings').getByRole('button', { name: 'Notification Settings', exact: true }).click()
    const title = dialog(q, 'Server Settings').locator('.settings-title')
    await title.waitFor()
    const heading = await title.boundingBox()
    // The title's line runs under where the pill would be; the pill is 24px above the window's foot instead.
    expect(heading!.y).toBeLessThan(56 + 32)
    await expect.poll(async () => { const at = (await pill.boundingBox())!; return Math.round(at.y + at.height) }).toBe(800 - 24)
  } finally {
    // Left open it stays in front, and every later test waits behind it.
    await q.close()
  }
}, 60_000)

test.skipIf(!ready)('settings: search keeps the sections whose name or settings match, Enter opens the first', async () => {
  await openSettings(page)
  const user = dialog(page, 'User settings')
  const sections = () => user.locator('.settings-nav-item').allTextContents()
  const search = user.getByRole('searchbox', { name: 'Search settings' })
  await search.fill('colour')
  await expect.poll(sections).toEqual(['My Account', 'Appearance', 'Accessibility'])
  // Discord's two groups: User Settings, then App Settings (Appearance, Accessibility, Notifications, Advanced).
  await search.fill('')
  const heads = await user.locator('.settings-nav-head').allTextContents()
  expect(heads.slice(0, 2)).toEqual(['User Settings', 'App Settings'])
  const grouped = await user.locator('.settings-nav').first().evaluate((nav) => {
    const out: Record<string, string[]> = {}
    let head = ''
    for (const el of nav.querySelectorAll('.settings-nav-head, .settings-nav-item')) {
      if (el.classList.contains('settings-nav-head')) out[(head = el.textContent!)] = []
      else if (head) out[head]!.push(el.textContent!)
    }
    return out
  })
  expect(grouped['User Settings']).toEqual(['My Account', 'Devices', 'Privacy', 'Secrets', 'Backup', 'Setup and health'])
  expect(grouped['App Settings']!.slice(0, 4)).toEqual(['Appearance', 'Accessibility', 'Notifications', 'Advanced'])
  await search.fill('reduced motion')
  await expect.poll(sections).toEqual(['Accessibility'])
  await search.press('Enter')
  await user.locator('.settings-head').getByRole('heading', { name: 'Accessibility' }).waitFor()
  await search.fill('qqq')
  await expect.poll(sections).toEqual([])
  await user.getByText('No settings match.').waitFor()
  await search.fill('')
  await expect.poll(async () => (await sections()).length).toBeGreaterThan(4)
  await page.keyboard.press('Escape')
  await user.waitFor({ state: 'detached' })
})

test.skipIf(!ready)('settings search lights the matched words in the nav and in the open section, in the theme’s highlight', async () => {
  await openSettings(page)
  const user = dialog(page, 'User settings')
  const search = user.getByRole('searchbox', { name: 'Search settings' })
  // What the highlight covers, by where it is: the nav or the section.
  const lit = () => page.evaluate(() => {
    const h = CSS.highlights.get('settings-search')
    return h ? [...h].map((r) => `${(r as Range).startContainer.parentElement!.closest('.settings-nav') ? 'nav' : 'section'}:${r.toString()}`) : []
  })
  await search.fill('appear')
  await expect.poll(lit).toContain('nav:Appear')
  await search.press('Enter')
  await user.locator('.settings-head').getByRole('heading', { name: 'Appearance' }).waitFor()
  await search.fill('theme')
  await expect.poll(async () => (await lit()).filter((x) => x.startsWith('section:')).length).toBeGreaterThan(0)
  expect((await lit()).every((x) => /:theme$/i.test(x))).toBe(true)
  // The highlight's colour is settings' own: nothing outside the settings layer is given one (a
  // rule for every element makes the browser work a highlight style out for each).
  const paint = (where: string) => page.evaluate((s) => getComputedStyle(document.querySelector(s)!, '::highlight(settings-search)').backgroundColor, where)
  expect(await paint('.settings-layer .settings-content')).not.toBe('rgba(0, 0, 0, 0)')
  expect(await paint('.sidebar')).toBe('rgba(0, 0, 0, 0)')
  // In a red row they stay red.
  await search.fill('sign out')
  await expect.poll(lit).toContain('nav:Out')
  expect(await user.locator('.settings-nav-item.red > span').evaluate((el) => getComputedStyle(el, '::highlight(settings-search)').color === getComputedStyle(el).color)).toBe(true)
  await search.fill('theme')
  fs.mkdirSync(shots, { recursive: true })
  for (const theme of ['vocorum', 'dark']) {
    await page.evaluate((t) => { if (t === 'dark') document.documentElement.dataset['theme'] = 'dark'; else delete document.documentElement.dataset['theme'] }, theme)
    await page.waitForTimeout(150)
    await page.screenshot({ path: path.join(shots, `settings-search-lit-${theme}.png`) })
  }
  await page.evaluate(() => delete document.documentElement.dataset['theme'])
  // Cleared, nothing is lit.
  await search.fill('')
  await expect.poll(lit).toEqual([])
  await page.keyboard.press('Escape')
  await user.waitFor({ state: 'detached' })
})

test.skipIf(!ready)('settings nav: the open page’s sections are nested under it, and the beam slides to the one clicked or scrolled to', async () => {
  await openSettings(page)
  const user = dialog(page, 'User settings')
  await user.locator('.settings-nav-item', { hasText: /^Appearance$/ }).click()
  const sub = user.locator('.settings-subnav')
  await sub.waitFor()
  // Its rows are the page's own headings, in order, right under the page's row.
  const names = await user.locator('.settings-content .settings-heading').allInnerTexts()
  await expect.poll(() => sub.locator('.settings-subnav-item').allInnerTexts()).toEqual(names)
  expect(names.length).toBeGreaterThan(1)
  expect(await sub.evaluate((el) => el.closest('.fold-box')!.previousElementSibling?.getAttribute('aria-current'))).toBe('page')
  const current = () => sub.locator('[aria-current="location"]').innerText()
  expect(await current()).toBe(names[0])
  // Measured on Discord (settings-nav.md): rows of one 20 line at a 36 pitch, 8 above the first and
  // below the last; the text at the page label's x, regular weight; one track 2 wide and
  // 36 x N - 16 tall under the page's icon; the beam 2 by 20 beside the current row.
  // Picked here, the list opens (Fold.tsx): measured once it has.
  await sub.evaluate((el) => Promise.all(el.closest('.fold-box')!.getAnimations({ subtree: true }).map((a) => a.finished)))
  const geometry = () => sub.evaluate((el) => {
    const parent = el.closest('.fold-box')!.previousElementSibling!
    const beam = el.querySelector('.settings-beam')!.getBoundingClientRect()
    const track = getComputedStyle(el, '::before')
    const rows = [...el.querySelectorAll('.settings-subnav-item')].map((r) => r.getBoundingClientRect())
    const text = el.querySelector('.settings-subnav-item span')!.getBoundingClientRect()
    const now = el.querySelector('[aria-current="location"]')!.getBoundingClientRect()
    const icon = parent.querySelector('svg')!.getBoundingClientRect()
    const label = parent.querySelector('span')!.getBoundingClientRect()
    const box = el.getBoundingClientRect()
    return {
      beam: [Math.round(beam.width), Math.round(beam.height)], row: Math.round(rows[0]!.height), pitch: Math.round(rows[1]!.top - rows[0]!.top),
      pad: [Math.round(rows[0]!.top - parent.getBoundingClientRect().bottom), Math.round(box.bottom - rows.at(-1)!.bottom)],
      track: [parseFloat(track.width), Math.round(box.height - parseFloat(track.top) - parseFloat(track.bottom)) === 36 * rows.length - 16],
      textX: Math.round(text.left - label.left), weight: getComputedStyle(el.querySelector('.settings-subnav-item')!).fontWeight,
      centred: Math.abs(beam.top + beam.height / 2 - (now.top + now.height / 2)) < 1, underIcon: Math.abs(beam.left + beam.width / 2 - (icon.left + icon.width / 2)) < 1,
    }
  })
  expect(await geometry()).toEqual({ beam: [2, 20], row: 20, pitch: 36, pad: [8, 8], track: [2, true], textX: 0, weight: '400', centred: true, underIcon: true })
  // Colours: the theme's faint text at rest, its strong text when current; no fill on either.
  await page.mouse.move(0, 0)
  const colours = await sub.evaluate((el) => {
    const [a, b] = [el.querySelector('.settings-subnav-item:not([aria-current])')!, el.querySelector('[aria-current="location"]')!].map((x) => getComputedStyle(x))
    const token = (n: string) => { const i = document.createElement('i'); i.style.color = `var(${n})`; el.append(i); const c = getComputedStyle(i).color; i.remove(); return c }
    return [a!.color === token('--text-faint'), b!.color === token('--text-strong'), a!.backgroundColor, b!.backgroundColor]
  })
  expect(colours).toEqual([true, true, 'rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'])
  // A click takes the beam there and scrolls the page to that section.
  const last = names.length - 1
  await sub.locator('.settings-subnav-item').nth(last).click()
  expect(await current()).toBe(names[last])
  await expect.poll(async () => (await geometry()).centred).toBe(true)
  await expect.poll(() => user.locator('.settings-body').evaluate((b) => b.scrollTop)).toBeGreaterThan(0)
  // Scrolled back to the top by hand, the beam follows to the first.
  await user.locator('.settings-body').hover()
  await page.mouse.wheel(0, -20_000)
  await expect.poll(current).toBe(names[0])
  // Another page: its own sections, the beam at its first.
  await user.locator('.settings-nav-item', { hasText: /^Accessibility$/ }).click()
  await expect.poll(() => user.locator('.settings-subnav').count().then((n) => (n ? user.locator('.settings-subnav').last().evaluate((el) => el.closest('.fold-box')!.previousElementSibling?.textContent) : 'Accessibility'))).toBe('Accessibility')
  // The sections of the page before are folded away.
  await expect.poll(() => user.locator('.settings-subnav').count()).toBeLessThan(2)
  await page.keyboard.press('Escape')
  await user.waitFor({ state: 'detached' })
})

test.skipIf(!ready)('settings: the accent is a row of round swatches (six presets, then Custom), its own choice in every theme, kept across a reload and applied before the app', async () => {
  await openSettings(page)
  await dialog(page).getByRole('button', { name: 'Appearance', exact: true }).click()
  const group = dialog(page).getByRole('radiogroup', { name: 'Accent colour' })
  const ring = () => group.getByRole('radio', { checked: true }).getAttribute('aria-label')
  const tokens = () => page.evaluate(() => {
    const s = document.documentElement.style
    return [document.documentElement.dataset['accent'] ?? null, s.getPropertyValue('--accent'), s.getPropertyValue('--accent-rgb'), s.getPropertyValue('--accent-ink'), localStorage.getItem('accentColour')]
  })
  // One row of round swatches of one size; nothing chosen: the ring is on the Vocorum theme's own cyan.
  expect(await group.getByRole('radio').evaluateAll((all) => all.map((r) => r.getAttribute('aria-label')))).toEqual(['Blurple', 'Cyan', 'Pink', 'Green', 'Violet', 'White', 'Custom'])
  expect(await group.getByRole('radio').evaluateAll((all) => { const r = all.map((x) => x.getBoundingClientRect()); return [new Set(r.map((x) => Math.round(x.top))).size, new Set(r.map((x) => `${Math.round(x.width)}x${Math.round(x.height)}`)).size, getComputedStyle(all[0]!).borderRadius] })).toEqual([1, 1, '50%'])
  expect(await ring()).toBe('Cyan')
  expect(await tokens()).toEqual([null, '', '', '', null])
  expect(await dialog(page).getByRole('textbox', { name: 'Accent colour: hex' }).count()).toBe(0)
  // Blurple, with white ink.
  await group.getByRole('radio', { name: 'Blurple' }).click()
  expect(await tokens()).toEqual(['blurple', '#5865f2', '88 101 242', '#ffffff', 'blurple'])
  // It is a choice of its own: it stays under the other theme, and ours can be picked there.
  const themes = dialog(page).getByRole('radiogroup', { name: 'Theme' })
  await themes.locator('label', { has: page.getByRole('radio', { name: 'Dark', exact: true }) }).click()
  expect(await ring()).toBe('Blurple')
  await group.getByRole('radio', { name: 'Pink' }).click()
  expect(await tokens()).toEqual(['pink', '#ff2e88', '255 46 136', '#0a0a0d', 'pink'])
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--busy-rgb').trim())).toBe('0 210 255')
  await themes.locator('label', { has: page.getByRole('radio', { name: 'Vocorum', exact: true }) }).click()
  expect(await ring()).toBe('Pink')
  // Green (the go buttons' own), white ink.
  await group.getByRole('radio', { name: 'Green' }).click()
  expect(await tokens()).toEqual(['green', '#028546', '2 133 70', '#ffffff', 'green'])
  // Custom, last: the hex field shows only now; a colour typed as hex.
  await group.getByRole('radio', { name: 'Custom' }).click()
  const hex = dialog(page).getByRole('textbox', { name: 'Accent colour: hex' })
  await hex.fill('7cfc00')
  expect(await tokens()).toEqual(['custom', '#7cfc00', '124 252 0', '#0a0a0d', '#7cfc00'])
  expect(await ring()).toBe('Custom')
  if (process.env['HUB_SCREENSHOTS']) {
    // Shot through the picker itself, so its tiles and ticks are the theme on screen.
    for (const theme of ['Vocorum', 'Dark']) {
      await themes.locator('label', { has: page.getByRole('radio', { name: theme, exact: true }) }).click()
      await dialog(page).getByRole('heading', { name: 'Accent colour' }).scrollIntoViewIfNeeded()
      await page.waitForTimeout(150)
      await page.screenshot({ path: path.join(shots, `accent-custom-${theme.toLowerCase()}.png`) })
    }
    await themes.locator('label', { has: page.getByRole('radio', { name: 'Vocorum', exact: true }) }).click()
  }
  // Kept, and applied before any app script runs.
  const bare = await context.newPage()
  await bare.route('**/assets/*.js', (r) => r.abort())
  await bare.goto(origin)
  expect(await bare.evaluate(() => [document.documentElement.dataset['accent'], document.documentElement.style.getPropertyValue('--accent'), document.documentElement.style.getPropertyValue('--accent-rgb'), document.documentElement.style.getPropertyValue('--accent-ink')])).toEqual(['custom', '#7cfc00', '124 252 0', '#0a0a0d'])
  await bare.close()
  // A preset closes Custom; "Use the theme's colour" goes back to following the theme, with nothing stored.
  await group.getByRole('radio', { name: 'Violet' }).click()
  expect(await hex.count()).toBe(0)
  if (process.env['HUB_SCREENSHOTS']) {
    for (const theme of ['Vocorum', 'Dark']) {
      await themes.locator('label', { has: page.getByRole('radio', { name: theme, exact: true }) }).click()
      await page.waitForTimeout(150)
      await page.screenshot({ path: path.join(shots, `accent-presets-${theme.toLowerCase()}.png`) })
    }
    // A swatch's name shows as the app's tooltip, as Discord's colour swatches do.
    await group.getByRole('radio', { name: 'Green' }).hover()
    await page.locator('.tip', { hasText: 'Green' }).waitFor()
    await page.screenshot({ path: path.join(shots, 'accent-tooltip-dark.png') })
    await themes.locator('label', { has: page.getByRole('radio', { name: 'Vocorum', exact: true }) }).click()
  }
  // Each swatch is named: its accessible name and, on hover, the app's tooltip.
  await group.getByRole('radio', { name: 'White' }).hover()
  await page.locator('.tip', { hasText: 'White' }).waitFor()
  await dialog(page).getByRole('button', { name: 'Use the theme’s colour' }).click()
  expect(await tokens()).toEqual([null, '', '', '', null])
  expect(await ring()).toBe('Cyan')
  await page.keyboard.press('Escape')
  await dialog(page).waitFor({ state: 'detached' })
})

test.skipIf(!ready)('settings: an accent picked before it became its own choice (the old key) still means Vocorum only: such a device stays blurple under the other theme', async () => {
  const rgb = () => page.evaluate(() => [document.documentElement.dataset['accent'] ?? null, document.documentElement.style.getPropertyValue('--accent'), getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim()])
  for (const old of ['cyan', 'pink']) {
    await page.evaluate((v) => { localStorage.setItem('accent', v); localStorage.setItem('theme', 'dark') }, old)
    await page.reload()
    await page.locator('.sidebar').waitFor()
    // Nothing set over the theme: its own blurple.
    expect((await rgb()).slice(1)).toEqual(['', '88 101 242'])
    await page.evaluate(() => localStorage.removeItem('theme'))
    await page.reload()
    await page.locator('.sidebar').waitFor()
    expect(await rgb()).toEqual(old === 'pink' ? ['pink', '', '255 46 136'] : [null, '', '0 210 255'])
  }
  // With the old pink, the picker's ring is on Pink under Vocorum; a pick there spends the old key.
  await openSettings(page)
  await dialog(page).getByRole('button', { name: 'Appearance', exact: true }).click()
  const group = dialog(page).getByRole('radiogroup', { name: 'Accent colour' })
  expect(await group.getByRole('radio', { checked: true }).getAttribute('aria-label')).toBe('Pink')
  await group.getByRole('radio', { name: 'Cyan' }).click()
  expect(await page.evaluate(() => [localStorage.getItem('accent'), localStorage.getItem('accentColour')])).toEqual([null, 'cyan'])
  await dialog(page).getByRole('button', { name: 'Use the theme’s colour' }).click()
  await page.keyboard.press('Escape')
  await dialog(page).waitFor({ state: 'detached' })
})

test.skipIf(!ready)('settings: the app icon row is the set drawn from the logo (its list and tiles), readable at 16 px; in a browser the tab’s icon follows, kept across a reload', async ({ onTestFinished }) => {
  const picker = await browser.newContext({ storageState: await context.storageState(), extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
  onTestFinished(() => picker.close())
  const page = await picker.newPage()
  await visit(page, `${origin}/#/c/${demo.kimaki.id}`)
  await page.locator('.sidebar').waitFor()
  await openSettings(page)
  await dialog(page).getByRole('button', { name: 'Appearance', exact: true }).click()
  const row = (p: Page) => dialog(p).getByRole('radiogroup', { name: 'App icon' })
  const onDevice = (p: Page) => dialog(p).getByRole('radio', { name: 'On device', exact: true }).click()
  await onDevice(page)
  const icons = row(page)
  await icons.scrollIntoViewIfNeeded()
  // The list and order are web/src/app-icons.json's, but for what only a Home Screen can show; the first is the default.
  const list = (JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../web/src/app-icons.json'), 'utf8')) as Array<{ id: string; name: string; only?: string }>).filter((i) => !i.only)
  expect(await icons.getByRole('radio').evaluateAll((all) => all.map((r) => (r as HTMLInputElement).value))).toEqual(list.map((i) => i.id))
  expect(await icons.locator('.settings-theme-label').allInnerTexts()).toEqual(list.map((i) => i.name))
  expect(await icons.getByRole('radio', { name: list[0]!.name }).isChecked()).toBe(true)
  // Each tile is its own SVG file, square.
  expect(await icons.locator('.settings-theme-tile').evaluateAll((all) => all.map((t) => { const r = t.getBoundingClientRect(); return [Math.round(r.width) === Math.round(r.height), getComputedStyle(t).backgroundImage.match(/\/icons\/([a-z-]+)\.svg/)?.[1]] }))).toEqual(list.map((i) => [true, i.id]))
  // The hub serves every tile and every tab icon (the tile's small cut, flat where the tile has a
  // metal finish), and each carries the one mark: the logo, in that tile's colours. A tab icon
  // drawn by the browser at its 16 px is still a solid shape (not thin lines gone grey) and the
  // same on both sides.
  for (const url of list.map((i) => `/icons/${i.id}.svg`)) {
    const res = await page.request.get(origin + url)
    expect([url, res.status(), res.headers()['content-type']?.split(';')[0]]).toEqual([url, 200, 'image/svg+xml'])
  }
  const drawn = await page.evaluate(
    (ids) =>
      Promise.all(
        [...ids.map((id) => `/icons/small/${id}.svg`), '/favicon.svg'].map(async (url) => {
          const res = await fetch(url)
          const img = new Image()
          img.src = url
          await img.decode()
          const c = document.createElement('canvas')
          c.width = c.height = 16
          const g = c.getContext('2d')!
          g.drawImage(img, 0, 0, 16, 16)
          const px = g.getImageData(0, 0, 16, 16).data
          const at = (x: number, y: number) => [px[(y * 16 + x) * 4]!, px[(y * 16 + x) * 4 + 1]!, px[(y * 16 + x) * 4 + 2]!]
          const far = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!)
          // The ground is the tile's colour beside the mark; the ink is the colour furthest from it.
          const ground = at(8, 1)
          let ink = ground
          for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) if (far(at(x, y), ground) > far(ink, ground)) ink = at(x, y)
          const cover = (x: number, y: number) => far(at(x, y), ground) / far(ink, ground)
          // Follow the two arms from separated tips through the middle to
          // adjacent pixels at the bottom. A bar or a filled wedge fails.
          const arms = (y: number) => Array.from({ length: 8 }, (_, x) => Math.min(cover(x, y), cover(15 - x, y)))
          const left = [5, 7, 9, 10].map(y => arms(y).findIndex(v => v > 0.8))
          const gap = Math.max(cover(7, 5), cover(8, 5), cover(7, 7), cover(8, 7))
          let lopsided = 0
          for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
            lopsided = Math.max(lopsided, Math.abs(cover(x, y) - cover(15 - x, y)))
          }
          return { url, status: res.status, type: res.headers.get('content-type'), left, gap, lopsided: Math.round(lopsided * 100) / 100, contrast: Math.round(far(ink, ground)) }
        }),
      ),
    list.map((i) => i.id),
  )
  expect(drawn.map((d) => [d.url, d.status, d.type?.split(';')[0]])).toEqual([...list.map((i) => `/icons/small/${i.id}.svg`), '/favicon.svg'].map((url) => [url, 200, 'image/svg+xml']))
  for (const d of drawn) {
    expect(d.left[0], `${d.url}: both arms visible`).toBeGreaterThanOrEqual(0)
    expect(d.left.every((x, i) => !i || x > d.left[i - 1]!), `${d.url}: both arms slope inward`).toBe(true)
    expect(d.left.at(-1), `${d.url}: arms meet in the centre`).toBe(7)
    expect(d.gap, `${d.url}: open centre between the arms`).toBeLessThan(0.2)
    expect(d.lopsided, `${d.url}: left and right differ at 16 px`).toBeLessThanOrEqual(0.05)
    expect(d.contrast, `${d.url}: ink against its tile`).toBeGreaterThan(150)
  }
  const tab = () => page.evaluate(() => document.querySelector<HTMLLinkElement>('link[rel="icon"]')!.getAttribute('href'))
  expect(await tab()).toBe('/favicon.svg')
  await icons.getByText(list[1]!.name, { exact: true }).click()
  expect(await tab()).toBe(`/icons/small/${list[1]!.id}.svg`)
  expect(await page.evaluate(() => localStorage.getItem('appIcon'))).toBe(list[1]!.id)
  if (process.env['HUB_SCREENSHOTS']) {
    // Shot through the picker itself, so the ring and the tick are the theme on screen: a computer, then a phone.
    const phone = await browser.newContext({ storageState: await picker.storageState(), extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, serviceWorkers: 'block' })
    onTestFinished(() => phone.close())
    const q = await phone.newPage()
    await visit(q, `${origin}/#/c/${demo.kimaki.id}`)
    await q.locator('.chat-title').first().waitFor()
    await q.getByRole('button', { name: 'Channels' }).first().click().catch(() => {})
    await openSettings(q)
    await dialog(q).getByRole('button', { name: /Appearance/ }).first().click()
    await onDevice(q)
    expect(await row(q).getByRole('radio').count()).toBe(list.length)
    for (const [where, p] of [['desktop', page], ['phone', q]] as const) {
      const themes = dialog(p).getByRole('radiogroup', { name: 'Theme', exact: true })
      for (const theme of ['Vocorum', 'Dark']) {
        await themes.locator('label', { has: p.getByRole('radio', { name: theme, exact: true }) }).click()
        await row(p).scrollIntoViewIfNeeded()
        await p.waitForTimeout(200)
        await p.screenshot({ path: path.join(shots, `app-icon-${where}-${theme.toLowerCase()}.png`) })
      }
      await themes.locator('label', { has: p.getByRole('radio', { name: 'Vocorum', exact: true }) }).click()
    }
  }
  await page.keyboard.press('Escape')
  await dialog(page).waitFor({ state: 'detached' })
  await page.reload()
  await page.locator('.sidebar').waitFor()
  await expect.poll(tab).toBe(`/icons/small/${list[1]!.id}.svg`)
  // The default again: the page's own file, nothing stored.
  await openSettings(page)
  await dialog(page).getByRole('button', { name: 'Appearance', exact: true }).click()
  await onDevice(page)
  await dialog(page).getByRole('radiogroup', { name: 'App icon' }).getByText(list[0]!.name, { exact: true }).click()
  expect(await tab()).toBe('/favicon.svg')
  expect(await page.evaluate(() => localStorage.getItem('appIcon'))).toBeNull()
  await page.keyboard.press('Escape')
  await dialog(page).waitFor({ state: 'detached' })
  // A choice that was taken out, kept from an earlier version, is shown as its twin.
  const retired = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../web/src/app-icons-retired.json'), 'utf8')) as Record<string, string>
  const [old, twin] = Object.entries(retired).find(([, t]) => t !== list[0]!.id)!
  await page.evaluate((id) => localStorage.setItem('appIcon', id), old)
  await page.reload()
  await page.locator('.sidebar').waitFor()
  await expect.poll(tab).toBe(`/icons/small/${twin}.svg`)
  await openSettings(page)
  await dialog(page).getByRole('button', { name: 'Appearance', exact: true }).click()
  await onDevice(page)
  expect(await dialog(page).getByRole('radiogroup', { name: 'App icon' }).getByRole('radio', { name: list.find((i) => i.id === twin)!.name }).isChecked()).toBe(true)
  await dialog(page).getByRole('radiogroup', { name: 'App icon' }).getByText(list[0]!.name, { exact: true }).click()
  await page.keyboard.press('Escape')
  await dialog(page).waitFor({ state: 'detached' })
}, 60_000)

test.skipIf(!ready)('settings: Esc in the search field clears a query first, then closes', async () => {
  await openSettings(page)
  const user = dialog(page, 'User settings')
  const search = user.getByRole('searchbox', { name: 'Search settings' })
  await search.fill('colour')
  await expect.poll(() => user.locator('.settings-nav-item').count()).toBe(3)
  await search.press('Escape')
  await expect.poll(() => search.inputValue()).toBe('')
  expect(await user.locator('.settings-nav-item').count()).toBeGreaterThan(4)
  expect(await user.count()).toBe(1)
  await search.press('Escape')
  await user.waitFor({ state: 'detached' })
})

test.skipIf(!ready)('settings: compact message display puts the name on the text line without an avatar, the group space applies, both kept on this device', async () => {
  await page.locator('.sidebar .channel', { hasText: 'kimaki' }).first().click()
  const head = page.locator('section.chat .message:has(.message-head)').first()
  await head.waitFor()
  const layout = () =>
    head.evaluate((m) => {
      const box = (s: string) => m.querySelector(s)!.getBoundingClientRect()
      return {
        inline: Math.abs(box('.author').top - box('.markdown').top) < 2,
        avatar: getComputedStyle(m.querySelector('.author-avatar')!).display !== 'none',
        gap: parseFloat(getComputedStyle(m).marginTop),
      }
    })
  await expect.poll(layout).toEqual({ inline: false, avatar: true, gap: 17 })

  await openSettings(page)
  await dialog(page).getByRole('button', { name: 'Accessibility', exact: true }).click()
  await dialog(page).getByRole('radiogroup', { name: 'Chat message display' }).getByText('Compact').click()
  const space = dialog(page).getByRole('slider', { name: 'Space between message groups' })
  await space.focus()
  await page.keyboard.press('ArrowLeft')
  await expect.poll(() => space.getAttribute('aria-valuetext')).toBe('8px')
  await page.keyboard.press('Escape')
  await dialog(page).waitFor({ state: 'detached' })
  await expect.poll(layout).toEqual({ inline: true, avatar: false, gap: 8 })

  await page.reload()
  await head.waitFor()
  await expect.poll(layout).toEqual({ inline: true, avatar: false, gap: 8 })

  await openSettings(page)
  await dialog(page).getByRole('button', { name: 'Accessibility', exact: true }).click()
  await dialog(page).getByRole('radiogroup', { name: 'Chat message display' }).getByText('Default').click()
  await space.focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Escape')
  await dialog(page).waitFor({ state: 'detached' })
  await expect.poll(layout).toEqual({ inline: false, avatar: true, gap: 17 })
})

test.skipIf(!ready)('settings: text size in chat scales message text and its line height, kept on this device', async () => {
  await page.locator('.sidebar .channel', { hasText: 'kimaki' }).first().click()
  const text = page.locator('section.chat .message .markdown').first()
  await text.waitFor()
  const size = () => text.evaluate((e) => [getComputedStyle(e).fontSize, getComputedStyle(e).lineHeight])
  await expect.poll(size).toEqual(['16px', '22px'])

  await openSettings(page)
  await dialog(page).getByRole('button', { name: 'Accessibility', exact: true }).click()
  const font = dialog(page).getByRole('slider', { name: 'Text size in chat' })
  await font.focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => font.getAttribute('aria-valuetext')).toBe('20px')
  // The preview follows at once.
  expect(await dialog(page).locator('.settings-preview .markdown').first().evaluate((e) => getComputedStyle(e).fontSize)).toBe('20px')
  await page.keyboard.press('Escape')
  await dialog(page).waitFor({ state: 'detached' })
  await expect.poll(size).toEqual(['20px', '27.5px'])
  // The rest of the app keeps its size.
  expect(await page.locator('.sidebar .channel').first().evaluate((e) => getComputedStyle(e).fontSize)).not.toBe('20px')

  await page.reload()
  await text.waitFor()
  await expect.poll(size).toEqual(['20px', '27.5px'])

  await openSettings(page)
  await dialog(page).getByRole('button', { name: 'Accessibility', exact: true }).click()
  await font.focus()
  await page.keyboard.press('Home')
  await expect.poll(() => font.getAttribute('aria-valuetext')).toBe('12px')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Escape')
  await dialog(page).waitFor({ state: 'detached' })
  await expect.poll(size).toEqual(['16px', '22px'])
})

// Verify persisted state in the same signed-in context. Only the application's reloads
// should pass through the 800 ms delay above; test assertions should not create stale reloads.
const state = async (p: Page) => {
  const response = await p.request.get(`${origin}/client/state`)
  expect(response.ok()).toBe(true)
  return response.json()
}

test.skipIf(!ready)('roles: a role row’s right-click menu has Edit, Duplicate, Delete (which asks first) and Copy ID; @everyone has Edit and Copy ID', async () => {
  await page.evaluate(() => localStorage.setItem('developer-mode', '1'))
  await openServerSettings(page)
  await dialog(page).getByRole('button', { name: 'Roles', exact: true }).click()
  await dialog(page).getByRole('button', { name: 'Create role' }).click()
  await dialog(page).getByRole('heading', { name: 'new role' }).waitFor()
  await dialog(page).locator('.settings-back').click()
  const roles = dialog(page).getByRole('region', { name: 'Roles' })
  const rows = (name: string) => roles.locator('.settings-channel', { hasText: name })
  await rows('new role').first().waitFor()
  const items = () => page.locator('[role="menuitem"]').allInnerTexts().then((t) => t.map((x) => x.trim()))
  await rows('new role').first().click({ button: 'right' })
  await expect.poll(items).toEqual(['Edit', 'Duplicate', 'Delete', 'Copy Role ID'])
  if (process.env['HUB_SCREENSHOTS']) for (const theme of ['vocorum', 'og']) {
    await page.evaluate((t) => { if (t === 'og') document.documentElement.dataset['theme'] = 'og'; else delete document.documentElement.dataset['theme'] }, theme)
    await page.waitForTimeout(150)
    await page.screenshot({ path: path.join(shots, `role-menu-${theme}.png`) })
  }
  await page.evaluate(() => delete document.documentElement.dataset['theme'])
  // Duplicate: a second role with the same name, colour and permissions.
  await page.locator('[role="menuitem"]', { hasText: 'Duplicate' }).click()
  await expect.poll(() => rows('new role').count()).toBe(2)
  // Delete asks first: Cancel keeps it, Delete role removes that one.
  await rows('new role').first().click({ button: 'right' })
  await page.locator('[role="menuitem"]', { hasText: 'Delete' }).click()
  const ask = page.getByRole('alertdialog', { name: 'Delete new role?' })
  await ask.waitFor()
  await page.keyboard.press('Escape')
  expect(await rows('new role').count()).toBe(2)
  await rows('new role').first().click({ button: 'right' })
  await page.locator('[role="menuitem"]', { hasText: 'Delete' }).click()
  await ask.getByRole('button', { name: 'Delete role' }).click()
  await expect.poll(() => rows('new role').count()).toBe(1)
  // Edit opens the role; @everyone can only be edited or have its id copied.
  await rows('new role').first().click({ button: 'right' })
  await page.locator('[role="menuitem"]', { hasText: 'Edit' }).click()
  await dialog(page).getByRole('heading', { name: 'new role' }).waitFor()
  await dialog(page).locator('.settings-back').click()
  await rows('@everyone').click({ button: 'right' })
  await expect.poll(items).toEqual(['Edit', 'Copy Role ID'])
  // A menu in settings: Back closes the menu alone (layers.ts useBackEntry), settings stays.
  await page.goBack()
  await expect.poll(items).toEqual([])
  expect(await dialog(page).isVisible()).toBe(true)
  // Tidy: the role made here goes.
  await rows('new role').first().click({ button: 'right' })
  await page.locator('[role="menuitem"]', { hasText: 'Delete' }).click()
  await ask.getByRole('button', { name: 'Delete role' }).click()
  await expect.poll(() => rows('new role').count()).toBe(0)
  await ask.waitFor({ state: 'detached' })
  await page.keyboard.press('Escape')
  await dialog(page).waitFor({ state: 'detached' })
})

test.skipIf(!ready)('people: a role with a permission, a private channel, an invite with a code', async () => {
  await openServerSettings(page)
  const guildId = t.config.guildId

  // A role, then one of its permissions switched on.
  await dialog(page).getByRole('button', { name: 'Roles', exact: true }).click()
  await dialog(page).getByRole('button', { name: 'Create role' }).click()
  await dialog(page).getByRole('heading', { name: 'new role' }).waitFor()
  await dialog(page).getByRole('switch', { name: 'Manage messages' }).click()
  await expect.poll(async () => {
    const role = (await state(page)).roles[guildId].find((r: { name: string }) => r.name === 'new role')
    return role ? (BigInt(role.permissions) & (1n << 13n)) !== 0n : false
  }).toBe(true)
  expect(await dialog(page).getByRole('switch', { name: 'Manage messages' }).getAttribute('aria-checked')).toBe('true')

  // A private channel: @everyone can't view it, the creator can.
  await dialog(page).getByRole('button', { name: 'Channels', exact: true }).click()
  await dialog(page).getByRole('button', { name: 'Create Channel' }).click()
  const create = page.getByRole('dialog', { name: 'Create Channel' })
  await create.getByRole('textbox', { name: 'Channel Name' }).fill('secret-plans')
  await create.getByRole('switch', { name: 'Private Channel' }).click()
  await create.getByRole('button', { name: 'Create Channel' }).click()
  await page.locator('.sidebar .channel', { hasText: 'secret-plans' }).waitFor()
  const secret = (await state(page)).channels.find((c: { name: string }) => c.name === 'secret-plans')
  const everyone = secret.permission_overwrites.find((o: { id: string }) => o.id === guildId)
  expect((BigInt(everyone.deny) & (1n << 10n)) !== 0n).toBe(true)
  // Its Permissions page shows it as private.
  await dialog(page).getByRole('button', { name: 'Edit secret-plans' }).click()
  const channel = dialog(page, 'Channel Settings')
  await channel.getByRole('button', { name: 'Permissions', exact: true }).click()
  await expect.poll(() => channel.getByRole('switch', { name: 'Private channel' }).getAttribute('aria-checked')).toBe('true')
  await page.keyboard.press('Escape')
  await channel.waitFor({ state: 'detached' })

  // An invite: a new person with a pairing code.
  await openServerSettings(page)
  await dialog(page).getByRole('button', { name: 'Members', exact: true }).click()
  await dialog(page).locator('.settings-content').getByRole('button', { name: 'Invite a person' }).click()
  await dialog(page).getByRole('textbox', { name: 'Username' }).fill('sam')
  await dialog(page).getByRole('button', { name: 'Create invite' }).click()
  const code = dialog(page).getByLabel('Pairing code')
  await code.waitFor()
  expect((await code.textContent())?.trim().length).toBeGreaterThanOrEqual(6)
  await dialog(page).locator('.settings-member', { hasText: 'sam' }).waitFor()
  // Welcome is one row's action among many: the neutral fill, not the accent, in both themes.
  const welcome = dialog(page).locator('.settings-member', { hasText: 'sam' }).getByRole('button', { name: 'Welcome' })
  await page.mouse.move(1, 1)
  for (const theme of ['vocorum', 'dark']) {
    await page.evaluate((th) => { if (th === 'dark') document.documentElement.dataset['theme'] = 'dark'; else delete document.documentElement.dataset['theme'] }, theme)
    await expect.poll(() => welcome.evaluate((el) => {
      const probe = document.createElement('div')
      probe.style.background = 'var(--button-fill, var(--fill-control-hover))'
      el.parentElement!.append(probe)
      const pair = [getComputedStyle(el).backgroundColor, getComputedStyle(probe).backgroundColor]
      probe.remove()
      return pair[0] === pair[1] ? 'same' : pair.join(' vs ')
    }), { message: theme }).toBe('same')
  }
  await page.evaluate(() => delete document.documentElement.dataset['theme'])
  // Back first dismisses the private result without leaving Members.
  await page.keyboard.press('Escape')
  await code.waitFor({ state: 'detached' })
  expect(await welcome.isVisible()).toBe(true)
  await page.keyboard.press('Escape')
  await dialog(page).waitFor({ state: 'detached' })
})

test.skipIf(!ready)('settings: screenshots of every section, desktop 2x', async () => {
  const desktop = await browser.newContext({ storageState: await context.storageState(), extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, serviceWorkers: 'block' })
  const p = await desktop.newPage()
  await visit(p, `${origin}/#/c/${demo.kimaki.id}`)
  await openSettings(p)
  const sections = ['My Account', 'Devices', 'Notifications', 'Appearance', 'Privacy', 'Secrets', 'Overview', 'Channels', 'Notification Settings', 'Privacy Settings', 'Roles', 'Members', 'Permissions']
  for (const [i, name] of sections.entries()) {
    if (name === 'Overview') await openServerSettings(p)
    await dialog(p).getByRole('button', { name, exact: true }).click()
    if (name === 'Devices') await dialog(p).getByRole('heading', { name: 'Current Device', exact: true }).waitFor()
    // The page is called what its row in the list is, and a button does not say again what stands beside it.
    await dialog(p).locator('.settings-title', { hasText: new RegExp(`^${name}$`) }).waitFor({ state: 'attached' })
    const twice = await dialog(p).locator('.settings-group-head').evaluateAll((heads) => heads.filter((h) => [...h.querySelectorAll('button')].some((b) => b.textContent?.trim() === h.querySelector('h3')?.textContent?.trim())).map((h) => h.textContent))
    expect(twice, name).toEqual([])
    await p.waitForTimeout(250)
    await p.screenshot({ path: path.join(shots, `settings-${String(i + 1).padStart(2, '0')}-${name.toLowerCase().replace(/\s+/g, '-')}.png`) })
  }
  // A role's editor and a pairing code for another device.
  await dialog(p).getByRole('button', { name: 'Roles', exact: true }).click()
  await dialog(p).getByRole('button', { name: 'Edit new role' }).click()
  await p.waitForTimeout(250)
  await p.screenshot({ path: path.join(shots, 'settings-role-editor.png') })
  await p.keyboard.press('Escape')
  await dialog(p).waitFor({ state: 'detached' })
  await openSettings(p)
  await dialog(p).getByRole('button', { name: 'Devices', exact: true }).click()
  // This test hub has no private network, so Add a device says no other device can reach it yet.
  await dialog(p).getByRole('button', { name: 'Make a code' }).click()
  await dialog(p).getByText(/Only this computer reaches the hub/).waitFor()
  await p.screenshot({ path: path.join(shots, 'settings-devices-pair.png') })
  // A project channel's own settings, from Channels.
  await openServerSettings(p)
  await dialog(p).getByRole('button', { name: 'Channels', exact: true }).click()
  await dialog(p).getByRole('button', { name: 'Edit kimaki' }).click()
  const channel = dialog(p, 'Channel Settings')
  for (const name of ['Overview', 'Notifications', 'Output view', 'Permissions', 'Delete Channel']) {
    await channel.getByRole('button', { name, exact: true }).click()
    await p.waitForTimeout(250)
    await p.screenshot({ path: path.join(shots, `channel-settings-${name.toLowerCase().replace(/\s+/g, '-')}.png`) })
  }
  await p.keyboard.press('Escape')
  await channel.waitFor({ state: 'detached' })
  await desktop.close()
}, 60_000)

// The phone's list and one section, in a browser's window and as the iPhone app (where the keyboard lies over
// the page and the message box carries a transform); the app's screenshots end in "-app".
for (const [mode, app] of MODES)
  test.skipIf(!ready)(`settings: a phone opens the list and a section, with screenshots (as ${mode})`, async () => {
    const phone = await browser.newContext({ storageState: await context.storageState(), extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, ...(app.ios && { userAgent: IOS_USER_AGENT.phone }), serviceWorkers: 'block' })
    if (app.ios) await iosApp(phone, origin, 'phone')
    const q = await phone.newPage()
    await visit(q, `${origin}/#/c/${demo.kimaki.id}`)
    await q.locator('.chat-title').first().waitFor()
    if (app.ios) await overlayOn(q)
    await q.getByRole('button', { name: 'Channels' }).first().click().catch(() => {})
    await openSettings(q)
    await q.waitForTimeout(400)
    const name = (shot: string) => path.join(shots, `settings-phone-${shot}${app.ios ? '-app' : ''}.png`)
    await q.screenshot({ path: name('list') })
    await dialog(q).getByRole('button', { name: /Notifications/ }).first().click()
    await dialog(q).getByRole('radiogroup', { name: 'Server default' }).waitFor()
    await q.waitForTimeout(250)
    await q.screenshot({ path: name('notifications') })
    await phone.close()
  }, 60_000)
