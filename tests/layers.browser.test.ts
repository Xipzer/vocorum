// The built web client in headless Chromium: one layer stack and one dialog shell.
// Escape closes the top layer only. Every dialog is found by role with a name, keeps Tab
// inside and gives focus back to what opened it. A finger's tap that dismisses a sheet
// presses nothing under it. The emoji picker stays in the window, starts in its search and
// closes from its own button. A menu keeps Tab, and takes its history entry with it.
// Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type BrowserContextOptions, type Locator, type Page } from 'playwright-core'
import { startTestHub, visit } from './helpers.ts'
import { initHub } from '../src/config.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const ready = fs.existsSync(path.join(webDir, 'index.html')) && executablePath

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let origin: string

// Open access on this computer: every page is the owner, with no pairing step.
beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ tailscaleLogin: null })
  await t.hub.stop()
  t.config = initHub(t.paths, { localAccess: 'open' })
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  browser = await chromium.launch({ executablePath })
  origin = `http://localhost:${hub.port}`
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

const PHONE = { viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true }

async function open(options: BrowserContextOptions = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block', ...options })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.locator('.messages .message').last().waitFor()
  return page
}

const frames = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
const focusIn = (el: Locator) => el.evaluate((node) => node.contains(document.activeElement))
const focused = (el: Locator) => el.evaluate((node) => node === document.activeElement)
const box = (page: Page) => page.locator('.chat:not(.split) .composer textarea')
// Closed and gone: a dialog on its way out is already hidden from roles, and is removed after its exit.
async function gone(page: Page, dialog: Locator) {
  await dialog.waitFor({ state: 'detached' })
  await expect.poll(() => page.locator('[data-leaving]').count()).toBe(0)
}

// Shift+Tab back past the first control and Tab on past the last: focus never leaves.
async function keepsTab(page: Page, dialog: Locator) {
  for (const key of ['Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab']) {
    await page.keyboard.press(key)
    expect(await focusIn(dialog), `${key} left the dialog`).toBe(true)
  }
}

test.skipIf(!ready)('Escape closes the emoji picker and leaves the side panel behind it', async () => {
  const page = await open()
  await box(page).focus()
  await page.keyboard.press('Control+f')
  const panel = page.locator('.side-panel')
  await panel.waitFor()
  await page.getByRole('button', { name: 'Emoji', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'Pick an emoji' })
  await picker.waitFor()
  // The picker takes focus once it is placed, which a loaded machine can take a while to do.
  await expect.poll(() => focused(picker.getByLabel('Search emoji')), { timeout: 15_000 }).toBe(true)
  await page.keyboard.press('Escape')
  await picker.waitFor({ state: 'detached' })
  expect(await panel.count()).toBe(1)
  // The next one is the panel's.
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'detached' })
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('Escape closes what was opened over settings, then settings', async () => {
  const page = await open()
  await page.locator('.user-panel-me').click()
  await page.getByRole('button', { name: 'User settings' }).click()
  const settings = page.getByRole('dialog', { name: 'User settings' })
  await settings.waitFor()
  for (const [keys, name, card] of [['Control+/', 'Keyboard shortcuts', '.shortcuts'], ['Control+k', 'Quick switcher', '.switcher']] as const) {
    await page.keyboard.press(keys)
    const over = page.getByRole('dialog', { name })
    await over.waitFor()
    // Over settings, not under it: the middle of the card is the card.
    expect(await over.evaluate((el, card) => { const r = el.getBoundingClientRect(); return Boolean(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest(card)) }, card)).toBe(true)
    expect(await focusIn(over)).toBe(true)
    await page.keyboard.press('Escape')
    await gone(page, over)
    expect(await settings.count()).toBe(1)
    await expect.poll(() => focusIn(settings)).toBe(true)
  }
  await page.keyboard.press('Escape')
  await gone(page, settings)
  // Settings gave focus back to the button its menu hangs from.
  await expect.poll(() => focused(page.locator('.user-panel-me'))).toBe(true)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('Back closes the innermost layer alone: a dialog over settings, then settings (every layer that takes Back has the one entry rule)', async () => {
  const page = await open()
  const layers = () => page.evaluate(() => (history.state as { layers?: string[] } | null)?.layers?.length ?? 0)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'User settings' }).click()
  const settings = page.getByRole('dialog', { name: 'User Settings' })
  await settings.waitFor()
  expect(await layers()).toBe(1)
  // A dialog opened over it (the quick switcher, Ctrl+K): its own entry, on top of settings'.
  await page.keyboard.press('Control+k')
  const switcher = page.locator('.switcher').first()
  await switcher.waitFor()
  await expect.poll(layers).toBe(2)
  // Back: the dialog goes, settings stays.
  await page.goBack()
  await switcher.waitFor({ state: 'detached' })
  expect(await settings.isVisible()).toBe(true)
  await expect.poll(layers).toBe(1)
  // Closed from inside (Escape), the dialog takes its entry with it: one Back then closes settings.
  await page.keyboard.press('Control+k')
  await switcher.waitFor()
  await expect.poll(layers).toBe(2)
  await page.keyboard.press('Escape')
  await switcher.waitFor({ state: 'detached' })
  await expect.poll(layers).toBe(1)
  expect(await settings.isVisible()).toBe(true)
  await page.goBack()
  await settings.waitFor({ state: 'detached' })
  expect(await layers()).toBe(0)
  await page.close()
})

test.skipIf(!ready)('every dialog has a role and a name, keeps Tab inside, closes on Escape and returns focus', async () => {
  const page = await open()
  await page.evaluate((id) => fetch(`/client/channels/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'layers-own-message' }) }), demo.thread.id)
  const own = page.locator('.messages .message', { hasText: 'layers-own-message' }).first()
  await own.waitFor()
  const menu = async (label: string) => {
    await own.click({ button: 'right', position: { x: 300, y: 8 } })
    await page.locator('.sheet').getByRole('menuitem', { name: label, exact: true }).click()
  }
  // Each: how it opens, and where focus is when it has closed (what opened it).
  const cases: Array<{ name: string | RegExp; open: () => Promise<void>; back?: () => Locator; after?: () => Promise<void> }> = [
    { name: 'Your answer', open: () => page.getByRole('button', { name: 'Other…' }).first().click(), back: () => page.getByRole('button', { name: 'Other…' }).first() },
    {
      name: 'Set Custom Status',
      open: async () => {
        await page.locator('.user-panel-me').click()
        await page.getByRole('button', { name: /^Status:/ }).click()
        await page.getByRole('menuitem', { name: 'Set Custom Status' }).click()
      },
      back: () => page.locator('.user-panel-me'),
    },
    {
      name: 'Modify Attachment',
      open: async () => {
        await page.locator('.composer input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') })
        await page.getByRole('button', { name: 'Modify Attachment' }).click()
      },
      back: () => page.getByRole('button', { name: 'Modify Attachment' }),
      after: () => page.getByRole('button', { name: 'Remove Attachment' }).click(),
    },
    { name: 'Keyboard shortcuts', open: async () => (await box(page).focus(), await page.keyboard.press('Control+/')), back: () => box(page) },
    { name: 'Quick switcher', open: async () => (await box(page).focus(), await page.keyboard.press('Control+k')), back: () => box(page) },
    {
      name: 'Schedule message',
      open: async () => {
        await box(page).fill('later')
        await page.getByRole('button', { name: 'Add to message' }).click()
        await page.getByRole('menuitem', { name: 'Schedule message' }).click()
        await page.getByRole('menuitem', { name: 'Pick a time' }).click()
      },
      back: () => page.getByRole('button', { name: 'Add to message' }),
      after: () => box(page).fill(''),
    },
    { name: 'Forward To', open: () => menu('Forward'), back: () => own },
    {
      name: 'Reactions',
      open: async () => {
        await own.hover()
        await own.locator('.message-actions .quick').first().click()
        await own.locator('.reaction.me').waitFor()
        await menu('Reactions')
      },
      back: () => own,
    },
    {
      name: /^Delete 1 message\?$/,
      open: async () => {
        await menu('Select Messages')
        await page.locator('.selection-dock').getByRole('button', { name: 'Delete' }).click()
      },
      back: () => page.locator('.selection-dock').getByRole('button', { name: 'Delete' }),
      // Escape was the dialog's alone: the selection it was opened from is still there.
      after: async () => expect(await page.locator('.selection-dock').count()).toBe(1),
    },
    // Last: a share replaces the page it lands on, so nothing is left to take focus back.
    {
      name: 'Share to',
      open: async () => {
        await page.keyboard.press('Escape')
        await page.locator('.selection-dock').waitFor({ state: 'detached' })
        await page.evaluate(async () => {
          const store = await caches.open('vocorum-share')
          await store.put('/share/meta', new Response(JSON.stringify({ text: 'Shared words', files: 0 })))
          location.hash = '#/share'
        })
      },
    },
  ]
  for (const item of cases) {
    await item.open()
    const dialog = page.getByRole('dialog', { name: item.name }).or(page.getByRole('alertdialog', { name: item.name }))
    await dialog.waitFor()
    expect(await dialog.getAttribute('aria-modal'), `${item.name} is modal`).toBe('true')
    await expect.poll(() => focusIn(dialog), { message: `${item.name} takes focus` }).toBe(true)
    await keepsTab(page, dialog)
    await page.keyboard.press('Escape')
    await gone(page, dialog)
    if (item.back) await expect.poll(() => focused(item.back!()), { message: `${item.name} returns focus` }).toBe(true)
    await item.after?.()
  }
  await page.context().close()
}, 120_000)

test.skipIf(!ready)('the profile card keeps focus inside and returns it to the name', async () => {
  const page = await open()
  const name = page.locator('.messages .message .author[role=button]').first()
  await name.focus()
  await page.keyboard.press('Enter')
  const card = page.locator('.sheet.profile-sheet')
  await card.waitFor()
  expect(await card.getAttribute('role')).toBe('dialog')
  await expect.poll(() => focusIn(card)).toBe(true)
  await keepsTab(page, card)
  await page.keyboard.press('Escape')
  await card.waitFor({ state: 'detached' })
  await expect.poll(() => focused(name)).toBe(true)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('the + menu keeps Tab, returns focus to its button, and takes its history entry with it', async () => {
  const page = await open()
  const plus = page.getByRole('button', { name: 'Add to message' })
  const sheet = page.locator('.sheet[role=menu]')
  const entry = () => page.evaluate(() => (history.state as { layers?: string[] } | null)?.layers?.at(-1) ?? null)
  await plus.focus()
  await page.keyboard.press('Enter')
  await sheet.waitFor()
  await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toBe('Upload a File')
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('Tab')
    expect(await focusIn(sheet)).toBe(true)
  }
  await page.keyboard.press('Escape')
  await sheet.waitFor({ state: 'detached' })
  await expect.poll(() => focused(plus)).toBe(true)
  expect(await entry()).toBe(null)

  // Closed by its parent (the shortcut presses + again), not by Back: the entry goes too.
  await page.keyboard.press('Enter')
  await sheet.waitFor()
  await expect.poll(entry).not.toBe(null)
  await page.keyboard.press('Control+Shift+u')
  await sheet.waitFor({ state: 'detached' })
  await expect.poll(entry).toBe(null)

  // The chat changes under an open menu (a notification, the switcher): the new page lands on
  // top of the menu's entry. Back steps over it to the chat itself, in one press.
  await plus.focus()
  await page.keyboard.press('Enter')
  await sheet.waitFor()
  await expect.poll(entry).not.toBe(null)
  const other = demo.thread.parentId!
  await page.evaluate((id) => { location.hash = `#/c/${id}` }, other)
  await page.waitForFunction((id) => location.hash === `#/c/${id}` && !document.querySelector('.sheet'), other)
  await page.evaluate(() => history.back())
  await page.waitForFunction((id) => location.hash === `#/c/${id}` && !(history.state as { layers?: string[] } | null)?.layers?.length, demo.thread.id)
  await page.evaluate(() => history.forward())
  await page.waitForFunction((id) => location.hash === `#/c/${id}`, other)
  await page.context().close()
}, 60_000)

for (const viewport of [{ width: 768, height: 420 }, { width: 800, height: 600 }]) {
  test.skipIf(!ready)(`the emoji picker at ${viewport.width}x${viewport.height}: inside the window, search focused, its button closes it`, async () => {
    const page = await open({ viewport })
    const button = page.getByRole('button', { name: 'Emoji', exact: true })
    const picker = page.locator('.emoji-picker')
    await box(page).focus()
    await button.click()
    await picker.locator('.emoji-cell').first().waitFor()
    const edges = await picker.evaluate((el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: innerWidth - r.right, bottom: innerHeight - r.bottom } })
    for (const [side, room] of Object.entries(edges)) expect(room, `${side} edge`).toBeGreaterThanOrEqual(0)
    // Typing goes to the search, not into the message.
    await expect.poll(() => focused(picker.getByLabel('Search emoji'))).toBe(true)
    await page.keyboard.type('smile')
    expect(await picker.getByLabel('Search emoji').inputValue()).toBe('smile')
    expect(await box(page).inputValue()).toBe('')
    // A second press on the button closes the picker and does not open it again. (In a
    // window too short to show both, the picker lies over the button: its shortcut presses it.)
    const at = (await button.boundingBox())!
    const covered = await page.evaluate(([x, y]) => Boolean(document.elementFromPoint(x!, y!)?.closest('.emoji-picker')), [at.x + at.width / 2, at.y + at.height / 2])
    if (covered) await page.keyboard.press('Control+e')
    else await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2)
    await picker.waitFor({ state: 'detached' })
    await frames(page)
    expect(await picker.count()).toBe(0)
    await expect.poll(() => focused(box(page))).toBe(true)
    await page.context().close()
  }, 60_000)
}

test.skipIf(!ready)('a phone: the tap that dismisses a sheet does not press what is under it', async () => {
  const page = await open(PHONE)
  // Counted on the way in, before anything can swallow it: the tap's click has happened.
  await page.evaluate(() => {
    const w = window as unknown as { taps: number }
    w.taps = 0
    window.addEventListener('click', () => w.taps++, true)
  })
  // A phone's bottom sheet: the options of a file in the message box.
  await page.locator('.composer > input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') })
  await page.locator('.upload-thumb-open').tap()
  const sheet = page.locator('.sheet-layer.phone .sheet')
  await sheet.waitFor()
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' && (a.effect as KeyframeEffect).target?.closest('.sheet-layer')).length)).toBe(0)
  const taps = await page.evaluate(() => (window as unknown as { taps: number }).taps)
  // Outside the sheet, on the header's Channels button.
  const under = (await page.locator('.chat-header button[aria-label="Channels"]:visible').first().boundingBox())!
  await page.touchscreen.tap(under.x + under.width / 2, under.y + under.height / 2)
  await sheet.waitFor({ state: 'detached' })
  await page.waitForFunction((n) => (window as unknown as { taps: number }).taps > n, taps)
  await frames(page)
  expect(await page.locator('.sidebar.open').count()).toBe(0)
  // The same for a dialog: a tap on the dimmed page closes it and goes no further.
  await page.getByRole('button', { name: 'Other…' }).first().tap()
  const dialog = page.getByRole('dialog', { name: 'Your answer' })
  await dialog.waitFor()
  await page.touchscreen.tap(under.x + under.width / 2, under.y + under.height / 2)
  await gone(page, dialog)
  await frames(page)
  expect(await page.locator('.sidebar.open').count()).toBe(0)
  // The button itself works again once the lifted finger's tap is spent.
  await expect.poll(async () => {
    if (!(await page.locator('.sidebar.open').count())) await page.touchscreen.tap(under.x + under.width / 2, under.y + under.height / 2)
    return page.locator('.sidebar.open').count()
  }).toBe(1)
  await page.context().close()
}, 60_000)
