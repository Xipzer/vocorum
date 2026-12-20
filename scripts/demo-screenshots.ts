// Screenshots for the README and docs, from a throwaway hub filled with
// invented content. Nothing here reads your own hub.
//   pnpm build:web && node --import tsx scripts/demo-screenshots.ts [outDir]
// Needs a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides).

import fs from 'node:fs'
import path from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { findChromium, LOGIN, startDemoHub } from './demo-hub.ts'

const out = path.resolve(process.argv[2] ?? 'docs/images')
const demo = await startDemoHub()
const { hub, say, general, t1, t2, t3, question, alex, adminChannel, hour } = demo

fs.mkdirSync(out, { recursive: true })
const browser = await chromium.launch({ executablePath: findChromium() })

async function device(viewport: { width: number; height: number }, scale: number, userAgent?: string) {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport, serviceWorkers: 'block', deviceScaleFactor: scale, colorScheme: 'dark', ...(userAgent && { userAgent }) })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  return page
}
const origin = `http://localhost:${hub.port}`
async function shot(page: Page, name: string) {
  const { width, height } = page.viewportSize()!
  await page.mouse.move(width < 600 ? width / 2 : 300, width < 600 ? 30 : height - 160)
  await page.waitForTimeout(300)
  await page.screenshot({ path: path.join(out, `${name}.png`) })
}

const page = await device({ width: 1440, height: 900 }, 2)
await page.goto(origin)
await page.getByText('Sign in with passkey').waitFor()
await shot(page, 'pair')
await page.getByLabel('Pairing code').fill(await hub.store.createPairing('Desktop'))
await page.getByText('Pair this device').click()
await page.locator('.sidebar').waitFor()
await page.evaluate(() => fetch('/client/me', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ global_name: 'Sam' }) }))
await page.goto(`${origin}/#/overview`)
await page.reload()
await page.getByText(/^Needs you/).first().waitFor()
await page.waitForTimeout(500)
await shot(page, 'overview')

await page.goto(`${origin}/#/c/${t1.id}`)
await page.getByText('Pushed, and added').waitFor()
await page.waitForTimeout(500)
await shot(page, 'thread')

await page.goto(`${origin}/#/c/${t2.id}`)
await page.getByText('How should old blog links').waitFor()
await page.waitForTimeout(500)
await shot(page, 'question')

const box = page.getByPlaceholder(/^Message /)
await box.fill('/mo')
await page.locator('.slash-item').first().waitFor()
await page.waitForTimeout(300)
await shot(page, 'slash-commands')
await box.fill('')

// A direct message with a friend.
const dm = (await page.evaluate(async (id) => (await (await fetch('/client/dms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipient_id: id }) })).json()) as { id: string }, alex.id)).id
await hub.twin.simulateUserMessage({ channelId: dm, userId: alex.id, content: 'Is the site move done? I want to send the new link round.' })
await say(dm, 'Nearly. One question left about the old blog links, then it ships.')
await hub.twin.simulateUserMessage({ channelId: dm, userId: alex.id, content: 'Great, ping me when it is live' })
await page.goto(`${origin}/#/c/${dm}`)
await page.getByText('ping me when it is live').waitFor()
await page.waitForTimeout(500)
await shot(page, 'dms')

// Reminders and scheduled messages, with the Scheduled panel open.
const schedule = (body: unknown) => page.evaluate(async (b) => void (await fetch('/client/schedules', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })), body)
const tomorrow9 = new Date(Date.now() + 24 * hour)
tomorrow9.setHours(9, 0, 0, 0)
await schedule({ kind: 'reminder', channel_id: t2.id, message_id: question.id, at: Date.now() + 3 * hour })
await schedule({ kind: 'message', channel_id: t2.id, content: 'Run the link check again and post the result', at: tomorrow9.getTime() })
await schedule({ kind: 'message', channel_id: t2.id, content: 'Weekly: summarise what changed on the site', at: tomorrow9.getTime(), cron: `0 ${tomorrow9.getUTCHours()} * * 1` })
await page.goto(`${origin}/#/c/${t2.id}`)
await page.getByText('How should old blog links').waitFor()
await page.locator('.chat-header button[aria-label="More"]').click()
await page.locator('.sheet-item', { hasText: /^Scheduled/ }).click()
await page.locator('.side-panel').getByText('Run the link check').waitFor()
await page.waitForTimeout(500)
await shot(page, 'reminders')
await page.keyboard.press('Escape')

// The Admin server: ask in plain words, approve in place.
await page.goto(`${origin}/#/c/${adminChannel.id}`)
await page.locator('.approval.open').waitFor()
await page.locator('.inline-requests .request-card').waitFor()
await page.waitForTimeout(500)
await shot(page, 'admin')

// Inviting a friend: an account and a pairing code for their first device.
await page.goto(`${origin}/#/c/${general.id}`)
await page.locator('.side-title').click()
await page.locator('.sheet-item', { hasText: 'Server settings' }).click()
await page.getByRole('dialog').getByRole('button', { name: 'Members', exact: true }).click()
const settings = page.getByRole('dialog')
await settings.getByRole('button', { name: 'Invite a person' }).click()
await settings.getByRole('textbox', { name: 'Username' }).fill('jordan')
await settings.getByRole('textbox', { name: 'Display name' }).fill('Jordan')
await settings.getByRole('button', { name: 'Create invite' }).click()
await settings.getByText('Jordan enters it').waitFor()
await page.waitForTimeout(500)
await shot(page, 'invite')
await page.keyboard.press('Escape')

// The desktop app (its window on Windows: the app's own title bar and controls).
const app = await device({ width: 1440, height: 900 }, 2, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36')
// A stand-in for the app's bridge, so the page draws the app's window chrome. As a string:
// tsx's helpers don't exist in the page.
// Its event channel says hello at once, so the page shows itself connected.
await app.context().addInitScript({
  content: "let cb = null; window.__TAURI_INTERNALS__ = { metadata: {}, transformCallback: (f) => ((cb = f), 1), invoke: async (cmd) => { if (cmd === 'events_subscribe') setTimeout(() => cb && cb({ index: 0, message: { t: 'HELLO', d: {} } }), 0); return cmd === 'window_maximized' ? false : null } }",
})
await app.context().addCookies(await page.context().cookies())
await app.goto(`${origin}/#/c/${t1.id}`)
await app.getByText('Pushed, and added').waitFor()
await app.waitForTimeout(500)
await shot(app, 'desktop-app')

const phone = await device({ width: 390, height: 844 }, 3)
await phone.goto(origin)
await phone.getByLabel('Pairing code').fill(await hub.store.createPairing('iPhone'))
await phone.getByText('Pair this device').click()
await phone.locator('.sidebar').waitFor({ state: 'attached' })
await phone.goto(`${origin}/#/c/${t3.id}`)
await phone.getByText('startup is now').waitFor()
await phone.waitForTimeout(500)
await shot(phone, 'phone-thread')
await phone.getByRole('button', { name: 'Channels' }).click()
await phone.locator('.sidebar.open').waitFor()
await phone.waitForTimeout(400)
await shot(phone, 'phone-channels')

await browser.close()
await demo.stop()
console.log(`Screenshots in ${out}`)
process.exit(0)
