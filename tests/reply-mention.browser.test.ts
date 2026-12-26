// The reply bar's "@ ON / @ OFF" toggle and the "@" on a reply header that pinged, as on Discord.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, TestDevice, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)

// Shift is held first, as a person holds it: held, the bar is Discord's Shift bar (MES0093), whose
// Reply starts the reply without its ping.
const hoverReply = async (page: Page, id: string, modifiers: Array<'Shift'> = []) => {
  await page.locator(`#m-${id}`).hover()
  for (const key of modifiers) await page.keyboard.down(key)
  await page.locator(`#m-${id}`).getByRole('button', { name: 'Reply', exact: true }).click()
  for (const key of modifiers) await page.keyboard.up(key)
}

test.skipIf(!chrome || !fs.existsSync(path.join(webDir, 'index.html')))('the reply bar toggles the ping; shift-click starts it off; a pinged reply header shows the @', async () => {
  const t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  const owner = await pairedDevice(t.hub), demo = await startDemoBot(t.hub), browser = await chromium.launch({ executablePath: chrome })
  try {
    const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'replier' } }), login = 'replier@example.test'
    await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: login }); await t.hub.refreshLogins()
    const member = new TestDevice(t.hub, { 'tailscale-user-login': login }); await member.pair(invite.code)
    const channel = demo.website.id, post = (device: TestDevice, json: object) => device.json(`/client/channels/${channel}/messages`, { method: 'POST', json })
    const question = await demo.website.send('Which logo should we use?')
    const mine = await post(owner, { content: 'The round one, I think.' })
    const pinged = await post(member, { content: 'Agreed.', message_reference: { message_id: mine.id }, allowed_mentions: { replied_user: true } })
    const quiet = await post(member, { content: 'Or the square.', message_reference: { message_id: mine.id }, allowed_mentions: { replied_user: false } })

    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
    const k = owner.cookie!.indexOf('='); await ctx.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
    const page = await ctx.newPage(); page.setDefaultTimeout(10_000)
    await visit(page, `${owner.origin}/#/c/${channel}`)
    await page.locator(`#m-${quiet.id}`).waitFor()
    expect(await page.locator(`#m-${pinged.id} .reply-preview strong`).textContent()).toMatch(/^@/)
    expect(await page.locator(`#m-${quiet.id} .reply-preview strong`).textContent()).not.toMatch(/^@/)

    const toggle = page.locator('.footer-line .reply-ping')
    await hoverReply(page, question.id)
    await expect.poll(() => toggle.textContent()).toBe('@ ON')
    expect(await toggle.getAttribute('aria-pressed')).toBe('true')
    await toggle.click()
    await expect.poll(() => toggle.textContent()).toBe('@ OFF')
    const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(`/client/channels/${channel}/messages`))
    await page.locator('.composer textarea').fill('The round one.')
    await page.locator('.composer textarea').press('Enter')
    expect((await sent).postDataJSON()).toMatchObject({ content: 'The round one.', message_reference: { message_id: question.id }, allowed_mentions: { replied_user: false } })
    await expect.poll(() => toggle.count()).toBe(0)

    await hoverReply(page, question.id, ['Shift'])
    await expect.poll(() => toggle.textContent()).toBe('@ OFF')
    await page.getByRole('button', { name: 'Cancel reply' }).click()
    await hoverReply(page, question.id)
    await expect.poll(() => toggle.textContent()).toBe('@ ON')
    // Your own message has Edit where Reply is, as on Discord: Reply is in its menu.
    await page.locator(`#m-${mine.id}`).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Reply', exact: true }).click()
    await page.locator('.footer-line', { hasText: 'Replying to' }).waitFor()
    expect(await toggle.count()).toBe(0)
  } finally { await browser.close(); await demo.stop(); await t.cleanup() }
}, 60_000)

// The same for a voice note: the reply and its @ are read when the note is sent, not when recording began.
test.skipIf(!chrome || !fs.existsSync(path.join(webDir, 'index.html')))('a voice note replies, and pings, as the reply bar stands when it is sent', async () => {
  const t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  const owner = await pairedDevice(t.hub), demo = await startDemoBot(t.hub)
  const browser = await chromium.launch({ executablePath: chrome, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
  try {
    const channel = demo.website.id
    const question = await demo.website.send('Which logo should we use?')
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
    const k = owner.cookie!.indexOf('='); await ctx.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
    const page = await ctx.newPage(); page.setDefaultTimeout(10_000)
    await visit(page, `${owner.origin}/#/c/${channel}`)
    await page.locator(`#m-${question.id}`).waitFor()
    const toggle = page.locator('.footer-line .reply-ping'), notes = page.locator('.message .voice-message')
    // Records until the timer shows a second, so there is sound to send.
    const record = async () => {
      await page.getByRole('button', { name: 'Record a voice message' }).click()
      await page.locator('.recording-label .num').filter({ hasText: /^0:0[1-9]/ }).waitFor()
    }
    // The hub hears of a note before its last byte is up, or takes it after: the same words either way.
    const posted = () => page.waitForRequest((r) => r.method() === 'POST' && new RegExp(`/client/channels/${channel}/messages(/when-uploaded)?$`).test(r.url()))

    // The ping is turned off while recording.
    await hoverReply(page, question.id)
    await expect.poll(() => toggle.textContent()).toBe('@ ON')
    await record()
    await toggle.click()
    await expect.poll(() => toggle.textContent()).toBe('@ OFF')
    let sent = posted()
    await page.getByRole('button', { name: 'Send voice message' }).click()
    expect((await sent).postDataJSON()).toMatchObject({ voice: true, message_reference: { message_id: question.id }, allowed_mentions: { replied_user: false } })
    await notes.nth(0).waitFor()
    await expect.poll(() => toggle.count()).toBe(0)

    // Reply is chosen while recording: the note is that reply, and the reply bar clears after it.
    await record()
    await hoverReply(page, question.id)
    await expect.poll(() => toggle.textContent()).toBe('@ ON')
    sent = posted()
    await page.getByRole('button', { name: 'Send voice message' }).click()
    expect((await sent).postDataJSON()).toMatchObject({ voice: true, message_reference: { message_id: question.id }, allowed_mentions: { replied_user: true } })
    await notes.nth(1).waitFor()
    await expect.poll(() => toggle.count()).toBe(0)
  } finally { await browser.close(); await demo.stop(); await t.cleanup() }
}, 60_000)
