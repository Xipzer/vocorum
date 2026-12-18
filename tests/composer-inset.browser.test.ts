// The message box's row of buttons has one inset all round: the first button (+) and the last one
// (the mic, Send, or the last of the ways to send) are centred as far from the box's left and right
// edges as from its top and bottom, in every state (empty, with text, recording, with the ways of a
// busy agent's thread) on a desktop and a phone. Measured on the button's centre, so a 36pt Send in
// its 44pt slot counts as its slot.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { LOGIN, pairedDevice, visit, type TestDevice } from './helpers.ts'
import type { Hub } from '../src/hub.ts'
import { COMPOSER_INSETS, composerScene, even, type Insets } from './composer-insets.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))

let scene: Awaited<ReturnType<typeof composerScene>>
let hub: Hub
let owner: TestDevice
let browser: Browser
let busy: string
let plain: string

beforeAll(async () => {
  if (!ready) return
  scene = await composerScene(webDir)
  ;({ hub, busy, plain } = scene)
  owner = await pairedDevice(hub, 'chromium')
  browser = await chromium.launch({ executablePath, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await scene?.stop()
})

async function open(size: 'desktop' | 'phone', channel: string, theme: string): Promise<Page> {
  const phone = size === 'phone'
  const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, ...(phone && { isMobile: true, hasTouch: true }), serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
  const origin = `http://localhost:${hub.port}`
  const split = owner.cookie!.indexOf('=')
  await context.addCookies([{ name: owner.cookie!.slice(0, split), value: owner.cookie!.slice(split + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await context.newPage()
  await page.addInitScript(value => localStorage.setItem('theme', value), theme)
  page.setDefaultTimeout(10_000)
  await visit(page, `${origin}/#/c/${channel}`)
  await page.locator('.composer textarea').waitFor()
  return page
}

// With one line of text: a desktop 28px, inside its rule, as Discord's; a phone 29pt, as Discord's
// iPhone app.
const insets = (p: Page) => p.evaluate<Insets>(COMPOSER_INSETS)

for (const theme of ['vocorum', 'dark']) for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!ready)(`${size} ${theme}: the first and last buttons sit as far from the sides as from the top and bottom, in every state`, async () => {
    const want = size === 'desktop' ? 28 : 29
    const seen: Record<string, unknown> = {}
    // An ordinary channel: empty, then with text.
    let p = await open(size, plain, theme)
    try {
      seen['empty'] = await insets(p)
      await p.locator('.composer textarea').fill('Next step')
      seen['text'] = await insets(p)
      await p.locator('.composer textarea').fill('')
      // Recording, locked (Enter on the mic).
      await p.getByRole('button', { name: 'Record a voice message' }).focus()
      await p.keyboard.press('Enter')
      await p.locator('.recording-label').waitFor()
      seen['recording'] = await insets(p)
      await p.keyboard.press('Escape')
    } finally {
      await p.context().close()
    }
    // A busy agent's thread: the ways in the box on a desktop; text and Send on a phone.
    p = await open(size, busy, theme)
    try {
      if (size === 'desktop') await p.locator('.composer .inline-ways').waitFor()
      seen['busy'] = await insets(p)
      await p.locator('.composer textarea').fill('Queue it')
      seen['busy with text'] = await insets(p)
    } finally {
      await p.context().close()
    }
    for (const [state, g] of Object.entries(seen)) expect(even(g as Insets), `${size}, ${state}: ${JSON.stringify(g)}`).toEqual([want, want, want, want, want, want])
  }, 90_000)
}
