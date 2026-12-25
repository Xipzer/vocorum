// As Discord: a paste with no field focused goes to the open chat's message box. Text lands at
// the box's caret, an image becomes an attachment as a paste into the box does, and the box
// takes focus. A focused field keeps its paste, a dialog over the app takes none to the box,
// and a chat he cannot write in has no box to take one. In split view the thread just opened,
// then the pane last used, has it, as it has typing.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { test, expect } from 'vitest'
import { Hub } from '../src/hub.ts'
import { P } from '../src/access.ts'
import { LOGIN, listedThread, pairedDevice, startTestHub, TestDevice, visit } from './helpers.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const icon = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png')).toString('base64')

// Ctrl+V as the browser delivers it: to what has focus, else the page.
const paste = (p: Page, what: { text?: string; image?: string }) =>
  p.evaluate(([text, b64]) => {
    const data = new DataTransfer()
    if (text) data.setData('text/plain', text)
    if (b64) data.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'shot.png', { type: 'image/png' }))
    const target = document.activeElement && document.activeElement !== document.body ? document.activeElement : document.body
    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, [what.text ?? '', what.image ? icon : ''] as const)

const context = async (browser: Browser, device: TestDevice, login: string) => {
  const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'tailscale-user-login': login }, serviceWorkers: 'block' })
  const k = device.cookie!.indexOf('=')
  await c.addCookies([{ name: device.cookie!.slice(0, k), value: device.cookie!.slice(k + 1), url: device.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  return c.newPage()
}

const inBox = (p: Page) => p.evaluate(() => document.activeElement === document.querySelector('.chat:not(.split) .composer textarea'))

test.skipIf(!chrome || !fs.existsSync(path.join(webDir, 'index.html')))('a paste with no field focused goes to the message box, and only there', async () => {
  const t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  const owner = await pairedDevice(t.hub), browser = await chromium.launch({ executablePath: chrome })
  try {
    const general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general')
    const thread = async (name: string) => {
      const starter = (await owner.json(`/client/channels/${general.id}/messages`, { method: 'POST', json: { content: `about ${name}` } })).id
      return (await owner.json(`/client/channels/${general.id}/messages/${starter}/threads`, { method: 'POST', json: { name } })).id as string
    }
    const alpha = await thread('Alpha'), beta = await thread('Beta')
    const p = await context(browser, owner, LOGIN)
    await visit(p, `${owner.origin}/#/c/${alpha}`)
    await p.getByPlaceholder('Message "Alpha"').waitFor()

    // A thread clicked in the channel list, then pasted: the text is in its box, which has focus. Beta
    // is read and idle, so it is behind #general's "N older" (LIST-009): unfolded when not listed.
    await (await listedThread(p, 'Beta', { channel: 'general' })).click()
    const box = p.getByPlaceholder('Message "Beta"')
    await box.waitFor()
    expect(await inBox(p)).toBe(false)
    await paste(p, { text: 'pasted words' })
    await expect.poll(() => box.inputValue()).toBe('pasted words')
    expect(await inBox(p)).toBe(true)

    // At the caret the box had, not over or after its text.
    await box.evaluate((el: HTMLTextAreaElement) => { el.setSelectionRange(6, 6); el.blur() })
    await paste(p, { text: ' in' })
    await expect.poll(() => box.inputValue()).toBe('pasted in words')

    // An image is an attachment, with its preview, as a paste into the box makes it.
    await p.locator('.sidebar .channel', { hasText: 'Beta' }).focus()
    await paste(p, { image: 'shot' })
    await expect.poll(() => p.locator('.composer-box .upload-tile:not(.busy) img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0).catch(() => false)).toBe(true)
    expect(await p.locator('.composer-box .upload-tile').getAttribute('aria-label')).toBe('shot.png')
    expect(await box.inputValue()).toBe('pasted in words')
    expect(await inBox(p)).toBe(true)

    // The search field keeps its own paste.
    await p.keyboard.press('Control+f')
    const search = p.getByRole('textbox', { name: 'Search messages' })
    await expect.poll(() => search.evaluate((el) => el === document.activeElement)).toBe(true)
    await paste(p, { text: 'query' })
    expect(await box.inputValue()).toBe('pasted in words')
    expect(await inBox(p)).toBe(false)
    // Escape with a query closes search and hands the keys back to the chat's box, as Discord's.
    await p.keyboard.press('Escape')
    await p.locator('.search-panel').waitFor({ state: 'detached' })
    await expect.poll(() => inBox(p)).toBe(true)
    await box.evaluate((el: HTMLTextAreaElement) => el.blur())

    // Settings open: nothing reaches the box, wherever the paste lands.
    await p.locator('.user-panel-me').click()
    await p.getByRole('button', { name: 'User settings' }).click()
    await p.getByRole('dialog', { name: 'User settings' }).waitFor()
    await paste(p, { text: 'not this' })
    await p.evaluate(() => document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: (() => { const d = new DataTransfer(); d.setData('text/plain', 'nor this'); return d })(), bubbles: true, cancelable: true })))
    await p.keyboard.press('Escape')
    await p.getByRole('dialog', { name: 'User settings' }).waitFor({ state: 'detached' })
    // While it fades, a press where it is still drawn is nobody's (gesture.ts, holdTaps).
    await p.locator('.settings-scrim').waitFor({ state: 'detached' })
    expect(await box.inputValue()).toBe('pasted in words')
    expect(await p.locator('.composer-box .upload-tile').count()).toBe(1)

    // Split view: the thread just opened beside its channel takes it, then the pane last used;
    // closing the pane or using the channel list hands it back to the main chat.
    await visit(p, `${owner.origin}/#/c/${general.id}`)
    await p.locator('.thread-card', { hasText: 'Alpha' }).click()
    const split = p.locator('.split-panel .composer textarea')
    await split.waitFor()
    await paste(p, { text: 'to the side' })
    await expect.poll(() => split.inputValue()).toBe('to the side')
    // Typing with nothing focused goes the same way.
    await p.locator('.split-panel .messages').click({ position: { x: 20, y: 20 } })
    await p.keyboard.type('s')
    await expect.poll(() => split.inputValue()).toBe('to the sides')
    // The attachment shortcut must target the same pane as that paste and first key.
    await p.keyboard.press('Control+Shift+u')
    await p.getByRole('menuitem', { name: 'Upload a file' }).waitFor()
    expect.soft(await p.locator('.split-panel .composer .attach').getAttribute('aria-expanded')).toBe('true')
    await p.keyboard.press('Escape')
    await p.locator('.sheet-layer').first().waitFor({state:'detached'})
    // An empty spot of the channel's own pane: under its last message (its top holds the Edit Channel button).
    const main = p.locator('.chat:not(.split) .messages')
    await main.click({ position: { x: 20, y: (await main.boundingBox())!.height - 12 } })
    await paste(p, { text: 'to the channel' })
    await expect.poll(() => p.locator('.chat:not(.split) .composer textarea').inputValue()).toBe('to the channel')
    expect(await split.inputValue()).toBe('to the sides')
    await p.locator('.split-panel .messages').click({ position: { x: 20, y: 20 } })
    await p.getByRole('button', { name: 'Close thread' }).click()
    await split.waitFor({ state: 'detached' })
    await paste(p, { text: ' again' })
    await expect.poll(() => p.locator('.chat:not(.split) .composer textarea').inputValue()).toBe('to the channel again')
    await p.locator('.thread-card', { hasText: 'Alpha' }).click()
    await split.waitFor()
    await p.locator('.split-panel .messages').click({ position: { x: 20, y: 20 } })
    await p.locator('.sidebar .channel', { hasText: 'Beta' }).click()
    await box.waitFor()
    await paste(p, { text: '!' })
    await expect.poll(() => box.inputValue()).toBe('pasted in words!')

    // A chat he cannot write in has no box: a paste there goes nowhere.
    const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } }), login = 'paste-reader@example.test'
    await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: login }); await t.hub.refreshLogins()
    const member = new TestDevice(t.hub, { 'tailscale-user-login': login }); await member.pair(invite.code)
    await owner.json(`/client/channels/${general.id}/permissions/${invite.user.id}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.SEND_MESSAGES | P.SEND_MESSAGES_IN_THREADS) } })
    const m = await context(browser, member, login)
    await visit(m, `${member.origin}/#/c/${general.id}`)
    await m.getByText('You don’t have permission to send messages here.').waitFor()
    await paste(m, { text: 'nowhere' })
    await paste(m, { image: 'shot' })
    expect(await m.locator('.composer textarea, .composer-box .upload-tile').count()).toBe(0)
  } finally { await browser.close(); await t.cleanup() }
}, 60_000)
