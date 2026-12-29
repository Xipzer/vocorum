// The built PWA in headless Chromium with its service worker: another app shares text, a link
// and files to Vocorum (Web Share Target). The worker keeps them on the device, the app opens
// on "Share to…", nothing is uploaded until Send, and Cancel drops the share. Without the
// worker the hub keeps nothing and the app asks to share again.
// Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { rewriteState, startTestHub } from './helpers.ts'
import { initHub } from '../src/config.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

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
let origin: string
const uploads: string[] = []

// Open access on this computer: the worker's own requests carry no proxy identity header.
beforeAll(async () => {
  if (!ready) return
  fs.mkdirSync(shots, { recursive: true })
  t = await startTestHub({ tailscaleLogin: null })
  await t.hub.stop()
  t.config = initHub(t.paths, { localAccess: 'open' })
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  browser = await chromium.launch({ executablePath })
  context = await browser.newContext({ viewport: { width: 1584, height: 991 }, deviceScaleFactor: 1 })
  context.on('request', (r) => r.url().includes('/client/uploads') && uploads.push(r.url()))
  const page = await context.newPage()
  origin = `http://localhost:${hub.port}`
  await page.goto(origin)
  await page.locator('.sidebar .channel', { hasText: 'Fix footer on short turns' }).waitFor()
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  // The app is closed when the share arrives.
  await page.close()
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

// What the share sheet does: a multipart POST navigation to the manifest's share_target action.
async function share(page: Page, fields: Record<string, string>) {
  await page.goto('about:blank')
  await page.setContent(`<form method="post" enctype="multipart/form-data" action="${origin}/share">${Object.keys(fields).map((k) => `<input name="${k}">`).join('')}<input type="file" name="files" multiple></form>`)
  for (const [k, v] of Object.entries(fields)) await page.locator(`input[name="${k}"]`).fill(v)
  await page.locator('input[type=file]').setInputFiles([
    { name: 'shot.png', mimeType: 'image/png', buffer: fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png')) },
    { name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') },
  ])
  await Promise.all([page.waitForURL(`${origin}/**`), page.locator('form').evaluate((f: HTMLFormElement) => f.submit())])
  await page.getByRole('dialog', { name: 'Share to' }).waitFor()
}

test.skipIf(!ready)('a share opens "Share to…" with the text and files, and Send posts them to the picked thread', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(webDir, 'manifest.webmanifest'), 'utf8'))
  expect(manifest.share_target).toMatchObject({ action: '/share', method: 'POST', enctype: 'multipart/form-data' })

  const page = await context.newPage()
  await share(page, { title: 'A page', text: 'Look at this', url: 'https://example.com/x' })
  const dialog = page.getByRole('dialog', { name: 'Share to' })
  await expect.poll(() => dialog.getByLabel('Message').inputValue()).toBe('Look at this\nhttps://example.com/x')
  await dialog.getByRole('listitem', { name: 'shot.png' }).waitFor()
  await dialog.getByRole('listitem', { name: 'notes.pdf' }).waitFor()
  await dialog.getByRole('radio', { name: /Fix footer on short turns/ }).waitFor()
  expect(await dialog.getByRole('button', { name: 'Send' }).isDisabled()).toBe(true)
  await page.screenshot({ path: path.join(shots, 'share-desktop.png') })

  await dialog.getByLabel('Search').fill('fix foot')
  await dialog.getByRole('radio', { name: /Fix footer on short turns/ }).click()
  await dialog.getByRole('listitem', { name: 'notes.pdf' }).getByRole('button').click()
  // Nothing has left the device yet.
  expect(uploads).toEqual([])
  await dialog.getByRole('button', { name: 'Send' }).click()

  await dialog.waitFor({ state: 'detached' })
  expect(page.url()).toContain(`#/c/${demo.thread.id}`)
  const sent = page.locator('.messages .message', { hasText: 'Look at this' }).filter({ has: page.locator('.attachments img') }).first()
  await sent.waitFor()
  expect(uploads).toHaveLength(1)
  const last = (await demo.thread.messages.fetch({ limit: 10 })).find((m) => m.content.startsWith('Look at this'))!
  expect(last.content).toBe('Look at this\nhttps://example.com/x')
  expect([...last.attachments.values()].map((a) => a.name)).toEqual(['shot.png'])
  expect(await page.evaluate(() => caches.has('vocorum-share'))).toBe(false)
  await page.close()
}, 120_000)

test.skipIf(!ready)('Cancel drops the shared files on a phone', async () => {
  const page = await context.newPage()
  await page.setViewportSize({ width: 390, height: 844 })
  uploads.length = 0
  await share(page, { title: 'Only a title', url: 'https://example.com/y' })
  const dialog = page.getByRole('dialog', { name: 'Share to' })
  await expect.poll(() => dialog.getByLabel('Message').inputValue()).toBe('Only a title\nhttps://example.com/y')
  await page.waitForTimeout(400)
  await page.screenshot({ path: path.join(shots, 'share-phone.png') })
  // By mistake: a file taken out, and the whole share, come back as they were, also after a start.
  const undo = (says: string) => page.locator('.snackbar', { hasText: says }).getByRole('button', { name: 'Undo' }), files = () => dialog.locator('.share-file').evaluateAll((all) => all.map((el) => el.getAttribute('aria-label')))
  await dialog.getByRole('button', { name: 'Remove shot.png' }).click()
  expect(await files()).toEqual(['notes.pdf'])
  await undo('File removed').click()
  expect(await files()).toEqual(['shot.png', 'notes.pdf'])
  await dialog.getByLabel('Message').fill('Written beside it')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await dialog.waitFor({ state: 'detached' })
  await undo('Share discarded').click()
  await dialog.waitFor()
  expect([await dialog.getByLabel('Message').inputValue(), await files()]).toEqual(['Written beside it', ['shot.png', 'notes.pdf']])
  await expect.poll(() => page.evaluate(async () => Boolean(await caches.match('/share/meta')))).toBe(true)
  await page.reload()
  await dialog.waitFor()
  expect([await dialog.getByLabel('Message').inputValue(), await files()]).toEqual(['Written beside it', ['shot.png', 'notes.pdf']])
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await dialog.waitFor({ state: 'detached' })
  await expect.poll(() => page.evaluate(() => caches.has('vocorum-share'))).toBe(false)
  expect(uploads).toEqual([])
  await page.close()
}, 120_000)

// Chats' names were cut short to make room for a project and a server that every row repeats.
test.skipIf(!ready)('a chat keeps its whole name; its project and server give way', async () => {
  const page = await context.newPage()
  await page.setViewportSize({ width: 440, height: 956 })
  await rewriteState(page, (state) => ({
    ...state,
    guilds: [{ ...state.guilds[0]!, name: 'Studio Desk Playground' }, ...state.guilds.slice(1), { ...state.guilds[0]!, id: '99', name: 'Other' }],
    channels: state.channels.map((c) => (c.id === demo.thread.parentId ? { ...c, name: 'kimaki-studio-desk' } : c)),
    threads: state.threads.map((c) => (c.id === demo.thread.id ? { ...c, name: 'Harbour Timetables Specialist' } : c)),
  }))
  await share(page, { text: 'Look at this' })
  const row = page.getByRole('dialog', { name: 'Share to' }).getByRole('radio', { name: /Harbour Timetables Specialist/ })
  await row.waitFor()
  expect(await row.innerText()).toMatch(/kimaki-studio-desk[\s\S]*Studio Desk Playground/)
  // Not by scrollWidth, which is rounded: a name short of a hundredth of a pixel ends in dots all the same.
  expect(await row.locator('.forward-label').evaluate((el) => {
    const words = document.createRange()
    words.selectNodeContents(el)
    return words.getBoundingClientRect().width - el.getBoundingClientRect().width
  })).toBeLessThan(0.02)
  await page.screenshot({ path: path.join(shots, 'share-names.png') })
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.close()
}, 60_000)

test.skipIf(!ready)('on a touch phone focus starts in the dialog, Enter in the message is a new line, and Send sends', async () => {
  // A real touch context: the pointer is coarse, as on the phones the share sheet lives on.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true })
  const posts: string[] = []
  phone.on('request', (r) => r.method() === 'POST' && /\/client\/(uploads|channels\/\d+\/messages)/.test(r.url()) && posts.push(r.url()))
  const first = await phone.newPage()
  await first.goto(origin)
  await first.locator('.sidebar .channel', { hasText: 'Fix footer on short turns' }).waitFor()
  await first.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  await first.close()

  const page = await phone.newPage()
  await share(page, { text: 'Line one' })
  expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
  const dialog = page.getByRole('dialog', { name: 'Share to' })
  // Focus is in the dialog, on the card itself: no field, so the keyboard stays down.
  await expect.poll(() => dialog.evaluate((el) => el === document.activeElement)).toBe(true)
  const message = dialog.getByLabel('Message')
  await expect.poll(() => message.inputValue()).toBe('Line one')
  await message.tap()
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Line two')
  expect(await message.inputValue()).toBe('Line one\nLine two')
  // With a destination picked Enter is still a new line: only the button sends.
  await dialog.getByRole('radio', { name: /Fix footer on short turns/ }).tap()
  await message.tap()
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Enter')
  expect(await message.inputValue()).toBe('Line one\nLine two\n')
  expect(await dialog.count()).toBe(1)
  expect(posts).toEqual([])
  await dialog.getByRole('button', { name: 'Send' }).tap()
  await dialog.waitFor({ state: 'detached' })
  await expect.poll(async () => [...(await demo.thread.messages.fetch({ limit: 10 })).values()].some((m) => m.content === 'Line one\nLine two')).toBe(true)
  await phone.close()
}, 120_000)

test.skipIf(!ready)('a share is offered again after a reload with the dialog open, until it is cancelled', async () => {
  const page = await context.newPage()
  await share(page, { text: 'Still here after a reload' })
  await page.reload()
  const dialog = page.getByRole('dialog', { name: 'Share to' })
  await dialog.waitFor()
  await expect.poll(() => dialog.getByLabel('Message').inputValue()).toBe('Still here after a reload')
  await dialog.getByRole('listitem', { name: 'shot.png' }).waitFor()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await dialog.waitFor({ state: 'detached' })
  await expect.poll(() => page.evaluate(() => caches.has('vocorum-share'))).toBe(false)
  await page.reload()
  await page.locator('.sidebar .channel', { hasText: 'Fix footer on short turns' }).waitFor()
  expect(await dialog.count()).toBe(0)
  expect(await page.evaluate(() => caches.has('vocorum-share'))).toBe(false)
  await page.close()
}, 120_000)

test.skipIf(!ready)('a failed replacement preserves the first share, and an old Cancel cannot delete its successor', async () => {
  const first = await context.newPage(), second = await context.newPage()
  try {
    await share(first, { text: 'First complete share' })
    await first.evaluate(() => fetch('/share', { method: 'POST', body: 'not multipart', redirect: 'manual' }).then(() => undefined))
    await first.reload()
    const dialog = first.getByRole('dialog', { name: 'Share to' })
    await dialog.waitFor({ timeout: 4000 })
    expect(await dialog.getByLabel('Message').inputValue()).toBe('First complete share')
    expect(await dialog.getByRole('listitem').count()).toBe(2)
    await share(second, { text: 'Second complete share' })
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await dialog.waitFor({ state: 'detached' })
    await second.reload()
    const current = second.getByRole('dialog', { name: 'Share to' })
    await current.waitFor({ timeout: 4000 })
    expect(await current.getByLabel('Message').inputValue()).toBe('Second complete share')
    await current.getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(() => second.evaluate(() => caches.has('vocorum-share'))).toBe(false)
  } finally { await first.close(); await second.close() }
}, 60_000)

test.skipIf(!ready)('a refused share can be edited and sent to another destination', async () => {
  const page = await context.newPage()
  try {
    await share(page, { text: 'Try a different place' })
    const dialog = page.getByRole('dialog', { name: 'Share to' })
    await dialog.getByRole('radio', { name: /Fix footer on short turns/ }).click()
    await page.route(`**/client/channels/${demo.thread.id}/messages`, (r) => r.request().method() === 'POST' ? r.fulfill({ status: 403, json: { error: 'Refused here' } }) : r.continue())
    await dialog.getByRole('button', { name: 'Send' }).click()
    await page.getByTitle('Refused here').waitFor()
    const other = dialog.getByRole('radio', { name: /website/ }).first()
    expect(await other.isEnabled()).toBe(true)
    await other.click()
    await dialog.getByLabel('Message').fill('Edited after refusal')
    await dialog.getByRole('listitem', { name: 'notes.pdf' }).getByRole('button').click()
    await dialog.getByRole('button', { name: 'Send' }).click()
    await dialog.waitFor({ state: 'detached' })
  } finally { await page.close() }
}, 45_000)

test.skipIf(!ready)('a share whose answer was lost keeps the edited message, file selection and send id over reload', async () => {
  const page = await context.newPage()
  try {
    await share(page, { text: 'Old title' })
    const dialog = page.getByRole('dialog', { name: 'Share to' })
    await dialog.getByLabel('Message').fill('Keep these edits')
    await dialog.getByRole('listitem', { name: 'notes.pdf' }).getByRole('button').click()
    await dialog.getByRole('radio', { name: /Fix footer on short turns/ }).click()
    const ids: string[] = []
    await page.route(`**/client/channels/${demo.thread.id}/messages`, async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      ids.push(route.request().postDataJSON().nonce)
      if (ids.length !== 1) return route.continue()
      await route.fetch()
      await route.fulfill({ status: 503, json: { error: 'Lost answer' } })
    })
    await dialog.getByRole('button', { name: 'Send' }).click()
    await page.getByTitle('Lost answer').waitFor({ timeout: 5000 })
    await page.reload()
    await dialog.waitFor()
    expect(await dialog.getByLabel('Message').inputValue()).toBe('Keep these edits')
    expect(await dialog.getByRole('listitem').count()).toBe(1)
    await dialog.getByRole('button', { name: 'Send' }).click()
    await dialog.waitFor({ state: 'detached' })
    expect(ids[0]).toBeTruthy()
    expect(ids).toEqual([ids[0], ids[0]])
    expect([...(await demo.thread.messages.fetch({ limit: 10 })).values()].filter((m) => m.content === 'Keep these edits')).toHaveLength(1)
  } finally { await page.close() }
}, 60_000)

test.skipIf(!ready)('a share the worker cannot read asks to share again', async () => {
  const page = await context.newPage()
  await page.goto('about:blank')
  await page.setContent(`<form method="post" enctype="text/plain" action="${origin}/share"><input name="text" value="not a form the worker reads"></form>`)
  await Promise.all([page.waitForURL(`${origin}/**`), page.locator('form').evaluate((f: HTMLFormElement) => f.submit())])
  await page.getByRole('alert').filter({ hasText: 'share it again' }).waitFor()
  expect(await page.getByRole('dialog', { name: 'Share to' }).count()).toBe(0)
  await page.close()
}, 120_000)

test.skipIf(!ready)('without the service worker the hub keeps nothing and the app asks to share again', async () => {
  const bare = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' })
  const sent: string[] = []
  bare.on('request', (r) => (r.url().includes('/client/uploads') || (r.method() === 'POST' && r.url().includes('/messages'))) && sent.push(r.url()))
  const page = await bare.newPage()
  await page.setContent(`<form method="post" enctype="multipart/form-data" action="${origin}/share"><input name="text" value="Look again"><input type="file" name="files"></form>`)
  await page.locator('input[type=file]').setInputFiles([{ name: 'shot.png', mimeType: 'image/png', buffer: fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png')) }])
  await Promise.all([page.waitForURL(`${origin}/**`), page.locator('form').evaluate((f: HTMLFormElement) => f.submit())])
  // Lost, so it looks and is told as every failure is, and he can send it away.
  const note = page.getByRole('alert').filter({ hasText: 'share it again' })
  await note.waitFor()
  await page.screenshot({ path: path.join(shots, 'share-again-phone.png') })
  expect(page.url()).toBe(`${origin}/`)
  expect(await page.getByRole('dialog', { name: 'Share to' }).count()).toBe(0)
  expect(sent).toEqual([])
  await note.getByRole('button', { name: 'Dismiss' }).tap()
  await note.waitFor({ state: 'detached' })
  await bare.close()
}, 60_000)
