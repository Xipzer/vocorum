// Create Thread and Forward from the message menu: right click on desktop, long press on phones.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LOGIN, pairedDevice, rewriteState, startTestHub, visit } from './helpers.ts'
import { finger } from './touch-kit.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache)
  .filter(s => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map(s => path.join(cache, s, 'chrome-linux64/chrome')).find(s => fs.existsSync(s)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))
const shots = process.env['HUB_SCREENSHOTS']

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let owner: Awaited<ReturnType<typeof pairedDevice>>
let browser: Browser

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] })
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] })
  await hub.start()
  owner = await pairedDevice(hub, 'message-actions')
  browser = await chromium.launch({ executablePath })
}, 60_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

const chat = async (name: string): Promise<string> => (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name } })).id
const post = async (channel: string, content: string): Promise<string> => (await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content } })).id

async function open(viewport: { width: number; height: number }, touch: boolean, channelId: string) {
  const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, colorScheme: 'dark', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  if (touch) {
    // An ordinary member can post and create public threads, but cannot manage them.
    const permissions = String((1n << 10n) | (1n << 11n) | (1n << 35n) | (1n << 38n))
    await rewriteState(page, state => ({ ...state, channels: state.channels.map(c => c.id === channelId ? { ...c, permissions } : c) }))
  }
  page.setDefaultTimeout(10_000)
  await visit(page, `${owner.origin}/#/c/${channelId}`)
  await page.locator('.chat-history .message').first().waitFor()
  return page
}

test.skipIf(!ready)('desktop: Create Thread names the thread from the message and opens it', async () => {
  const channel = await chat('plans')
  const message = await post(channel, 'Plan the spring launch\nwith a second line')
  const page = await open({ width: 1584, height: 991 }, false, channel)
  await page.locator(`#m-${message}`).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Create Thread' }).click()
  const dialog = page.getByRole('dialog', { name: 'Create Thread' })
  const name = dialog.getByRole('textbox', { name: 'Thread Name' })
  expect(await name.inputValue()).toBe('Plan the spring launch')
  if (shots) await page.screenshot({ path: path.join(shots, 'create-thread-desktop.png') })
  await name.fill('Spring launch')
  await dialog.getByRole('button', { name: 'Create Thread' }).click()
  await expect.poll(() => dialog.count()).toBe(0)
  // The thread opens beside the channel, named as typed, and the message carries its card.
  await page.locator('.chat.split').getByText('Spring launch').first().waitFor()
  const thread = (await owner.json('/client/state')).threads.find((c: { id: string }) => c.id === message)
  expect(thread?.name).toBe('Spring launch')
  await page.locator(`#m-${message}`).getByText('Spring launch').first().waitFor()
  // One thread per message: the menu no longer offers another.
  await page.locator(`#m-${message}`).first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Reply' }).waitFor()
  expect(await page.getByRole('menuitem', { name: 'Create Thread' }).count()).toBe(0)
  await page.context().close()
})

test.skipIf(!ready)('desktop: Forward sends the message and an optional note to the picked channel', async () => {
  const from = await chat('design-notes')
  const to = await chat('weekly-digest')
  const message = await post(from, 'The new palette is ready for review')
  const page = await open({ width: 1584, height: 991 }, false, from)
  await page.locator(`#m-${message}`).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Forward' }).click()
  const dialog = page.getByRole('dialog', { name: 'Forward To' })
  await dialog.getByRole('textbox', { name: 'Search' }).fill('weekly')
  await dialog.getByRole('option', { name: /weekly-digest/ }).click()
  await dialog.getByRole('textbox', { name: 'Add an optional message' }).fill('For the digest')
  if (shots) await page.screenshot({ path: path.join(shots, 'forward-desktop.png') })
  await dialog.getByRole('button', { name: 'Send' }).click()
  await expect.poll(() => dialog.count()).toBe(0)
  const sent = (await owner.json(`/client/channels/${to}/messages`)).messages
  expect(sent.map((m: { content: string; message_reference?: { type?: number }; message_snapshots?: Array<{ message: { content: string } }> }) => [m.message_reference?.type ?? null, m.message_snapshots?.[0]?.message.content ?? m.content]))
    .toEqual([[1, 'The new palette is ready for review'], [null, 'For the digest']])
  // The target shows it as a forward.
  await visit(page, `${owner.origin}/#/c/${to}`)
  await page.locator('.forwarded').getByText('The new palette is ready for review').waitFor()
  await page.context().close()
})

test.skipIf(!ready)('Forward: Esc closes it with the focus anywhere, and a place already sent to is not sent to again', async () => {
  const from = await chat('release-notes')
  const first = await chat('retry-first')
  const second = await chat('retry-second')
  const message = await post(from, 'Version nine is out')
  const page = await open({ width: 1584, height: 991 }, false, from)
  const dialog = page.getByRole('dialog', { name: 'Forward To' })
  const forward = async () => {
    await page.locator(`#m-${message}`).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Forward' }).click()
    await dialog.waitFor()
  }
  // A click on the quote leaves the focus on the page: Esc still closes, and the chat keeps its channel.
  await forward()
  await dialog.locator('.message-quote').click()
  await page.keyboard.press('Escape')
  await expect.poll(() => dialog.count()).toBe(0)
  expect(await page.evaluate(() => location.hash)).toContain(from)

  await forward()
  for (const name of ['retry-first', 'retry-second']) {
    await dialog.getByRole('textbox', { name: 'Search' }).fill(name)
    await dialog.getByRole('option', { name: new RegExp(name) }).click()
  }
  let refuse = true
  await page.route(`**/client/channels/${second}/messages`, (route) => (refuse && route.request().method() === 'POST' ? route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"The hub is restarting"}' }) : route.continue()))
  await dialog.getByRole('button', { name: 'Send' }).click()
  await dialog.getByText('The hub is restarting').waitFor()
  refuse = false
  await dialog.getByRole('button', { name: 'Send' }).click()
  await expect.poll(() => dialog.count()).toBe(0)
  for (const to of [first, second]) expect((await owner.json(`/client/channels/${to}/messages`)).messages.length).toBe(1)
  await page.context().close()
})

test.skipIf(!ready)('a refused forward does not silently preselect that destination on reopening', async () => {
  const from = await chat('source-refusal'), target = await chat('refused-forward')
  const message = await post(from, 'Pick again')
  const page = await open({ width: 1584, height: 991 }, false, from)
  try {
    const dialog = page.getByRole('dialog', { name: 'Forward To' })
    const forward = async () => {
      await page.locator(`#m-${message}`).click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Forward' }).click()
      await dialog.waitFor()
    }
    await forward()
    await dialog.getByRole('textbox', { name: 'Search' }).fill('refused-forward')
    await dialog.getByRole('option', { name: /refused-forward/ }).click()
    await dialog.getByLabel('Add an optional message').fill('Original note')
    await page.route(`**/client/channels/${target}/messages`, (r) => r.fulfill({ status: 403, json: { error: 'Refused here' } }))
    await dialog.getByRole('button', { name: 'Send' }).click()
    await dialog.getByText('Refused here').waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    await forward()
    // What he wrote is there still; to whom is his to pick again.
    expect(await dialog.getByLabel('Add an optional message').inputValue()).toBe('Original note')
    expect(await dialog.getByRole('option', { selected: true }).count()).toBe(0)
  } finally { await page.context().close() }
}, 45_000)

test.skipIf(!ready)('a lost forward and a lost note resume independently across reload at the second destination', async () => {
  const from = await chat('source-note'), first = await chat('one-note'), second = await chat('two-note')
  const message = await post(from, 'Read me once')
  const page = await open({ width: 1584, height: 991 }, false, from)
  try {
    const dialog = page.getByRole('dialog', { name: 'Forward To' })
    const forward = async () => {
      await page.locator(`#m-${message}`).click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Forward' }).click()
      await dialog.waitFor()
    }
    await forward()
    for (const name of ['one-note', 'two-note']) {
      await dialog.getByRole('textbox', { name: 'Search' }).fill(name)
      await dialog.getByRole('option', { name: new RegExp(name) }).click()
    }
    const note = dialog.getByLabel('Add an optional message')
    await note.fill('Read this too')
    const ids: string[] = []
    await page.route('**/client/channels/*/messages', async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      ids.push(route.request().postDataJSON().nonce)
      if (ids.length !== 3 && ids.length !== 5) return route.continue()
      await route.fetch()
      return route.fulfill({ status: 503, json: { error: 'Lost answer' } })
    })
    for (let i = 0; i < 2; i++) {
      await dialog.getByRole('button', { name: 'Send' }).click()
      await dialog.getByText('Lost answer').waitFor({ timeout: 5000 })
      await page.reload()
      await forward()
      expect(await note.inputValue()).toBe('Read this too')
    }
    await dialog.getByRole('button', { name: 'Send' }).click()
    await dialog.waitFor({ state: 'detached' })
    expect(new Set(ids).size).toBe(4)
    expect(ids).toEqual([ids[0], ids[1], ids[2], ids[2], ids[4], ids[4]])
    for (const id of [first, second]) expect((await owner.json(`/client/channels/${id}/messages`)).messages).toHaveLength(2)
  } finally { await page.context().close() }
}, 60_000)

test.skipIf(!ready)('phone: the long-press sheet offers Forward and Create Thread', async () => {
  const channel = await chat('phone-chat')
  const message = await post(channel, 'Long press me')
  await post(channel, 'Later message\n'.repeat(50))
  const page = await open({ width: 390, height: 844 }, true, channel)
  const row = page.locator(`#m-${message}`)
  const client = await page.context().newCDPSession(page)
  // CDP touches raw screen coordinates. Wait for the message to be stable and hit-testable first.
  await row.tap({ trial: true })
  const box = (await row.boundingBox())!
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
  // Held until the sheet is up, not for a fixed time: under load the press timer can fire late,
  // and a lift before it is a tap.
  await page.getByRole('menuitem', { name: 'Forward' }).waitFor({ timeout: 5000 })
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  // The lifted finger's click is swallowed for a moment, as on a real phone.
  await page.waitForTimeout(450)
  await page.getByRole('menuitem', { name: 'Forward' }).waitFor()
  await page.getByRole('menuitem', { name: 'Create Thread' }).waitFor()
  if (shots) await page.screenshot({ path: path.join(shots, 'message-sheet-phone.png') })
  const item = (await page.getByRole('menuitem', { name: 'Create Thread' }).boundingBox())!
  await page.touchscreen.tap(item.x + item.width / 2, item.y + item.height / 2)
  const dialog = page.getByRole('dialog', { name: 'Create Thread' })
  if (shots) {
    await dialog.waitFor()
    await page.screenshot({ path: path.join(shots, 'create-thread-phone.png') })
  }
  expect(await dialog.getByRole('textbox', { name: 'Thread Name' }).inputValue()).toBe('Long press me')
  await dialog.getByRole('button', { name: 'Create Thread' }).click()
  // Phones open the thread in place of the channel.
  await page.waitForURL(new RegExp(`#/c/${message}`))
  await page.context().close()
})

test.skipIf(!ready)('phone: Forward opens with the keyboard down, and its two fields can be seen on the sheet in every theme', async () => {
  const channel = await chat('phone-forward')
  const message = await post(channel, 'Forward me')
  const page = await open({ width: 390, height: 844 }, true, channel)
  try {
    const row = page.locator(`#m-${message}`)
    const client = await page.context().newCDPSession(page)
    await row.tap({ trial: true })
    const box = (await row.boundingBox())!
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] })
    const item = page.getByRole('menuitem', { name: 'Forward' })
    await item.waitFor({ timeout: 5000 })
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(450)
    await item.tap()
    const dialog = page.getByRole('dialog', { name: 'Forward To' })
    await dialog.waitFor()
    // The list he picks from stays whole until he taps the field, as in every other sheet (Dialog.tsx).
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('INPUT')
    for (const theme of ['vocorum', 'light', 'ash', 'dark', 'onyx']) {
      const fields = await dialog.evaluate((card, theme) => {
        document.documentElement.dataset.theme = theme
        const probe = card.querySelector('.modal-body')!.appendChild(document.createElement('div'))
        probe.className = 'field'
        const plain = probe.appendChild(document.createElement('input'))
        const look = (el: Element) => { const s = getComputedStyle(el); return `${s.backgroundColor} ${s.boxShadow}` }
        plain.style.transition = 'none'
        const want = look(plain), got = ['.forward-search', '.forward-note'].map((f) => look(card.querySelector(f)!))
        probe.remove()
        return { want, got }
      }, theme)
      expect(fields.got, theme).toEqual([fields.want, fields.want])
    }
  } finally { await page.context().close() }
}, 60_000)

test.skipIf(!ready)('picking messages: the box of a reply does not stand on the curve of its reply line', async () => {
  const channel = await chat('picking-replies')
  const first = await post(channel, 'Is the crane booked?')
  const reply = (await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: 'It is', message_reference: { message_id: first } } })).id
  for (const touch of [false, true]) {
    const page = await open(touch ? { width: 390, height: 844 } : { width: 1584, height: 991 }, touch, channel)
    try {
      const row = page.locator(`#m-${reply}`), curve = row.locator('.reply-spine')
      await curve.waitFor()
      if (touch) await row.dispatchEvent('contextmenu', { clientX: 200, clientY: 300 })
      else await row.click({ button: 'right' })
      const pick = page.getByRole('menuitem', { name: 'Select Messages' })
      if (touch) {
        // The sheet comes up at half its height with this row below the screen; a finger draws it up.
        await page.locator('.sheet.half').waitFor()
        const hand = await finger(page, { x: 200 })
        await hand.down(600)
        for (let y = 580; y >= 260; y -= 20) await hand.move(y)
        await hand.up()
        await page.locator('.sheet:not(.half)').waitFor()
        await expect.poll(async () => (await pick.boundingBox())!.y).toBeLessThan(844 - 56)
      }
      await pick.click()
      await page.locator('.pick-mark').first().waitFor()
      expect(await curve.evaluate((el) => getComputedStyle(el).visibility)).toBe('hidden')
      if (shots) await page.screenshot({ path: path.join(shots, `picking-reply-${touch ? 'phone' : 'desktop'}.png`) })
      await page.getByRole('button', { name: 'Cancel' }).click()
      await expect.poll(() => curve.evaluate((el) => getComputedStyle(el).visibility)).toBe('visible')
    } finally { await page.context().close() }
  }
}, 60_000)
