// Every sheet is a layer of the whole screen, wherever it is opened from: its backdrop covers the
// window, Escape, Back and a press beside it close it alone (the one under it stays), and focus
// goes back to what opened it. Standard groups, a card, a picker, a menu over a sheet, and a menu
// opened from the channel column, whose layout containment holds fixed layers to its own box.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let pick = ''
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (let i = 0; i < 24; i++) await f.demo.website.send(`Line ${i} of the garden plan, long enough to fill a row`)
  const options = Array.from({ length: 25 }, (_, i) => ({ label: `Project ${i + 1}`, value: `project-${i}` }))
  pick = (await f.demo.website.send({ content: 'Choose a project', components: [{ type: 1, components: [{ type: 3, custom_id: 'project', placeholder: 'Choose a project', options }] }] })).id
  await f.demo.website.send('The last line')
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const open = (p: Page) => p.locator('.sheet-layer:not([data-leaving])')
const settle = (p: Page) => p.waitForTimeout(450)
const focusOf = (p: Page) => p.evaluate(() => { const a = document.activeElement as HTMLElement | null; return a && a !== document.body ? `${a.tagName} ${a.className} ${a.getAttribute('aria-label') ?? a.textContent?.slice(0, 30)}` : 'body' })

async function check(p: Page, name: string, opener: Locator, show: () => Promise<void>, phone: boolean) {
  const under = await open(p).count()
  await opener.scrollIntoViewIfNeeded()
  await opener.focus()
  const from = await focusOf(p)
  const vp = p.viewportSize()!
  const shown = async () => { await show(); await expect.poll(() => open(p).count(), { message: `${name} opens` }).toBe(under + 1); await settle(p) }
  const closed = async (how: string) => {
    await expect.poll(() => open(p).count(), { message: `${name}: ${how} closes it alone` }).toBe(under)
    await settle(p)
    expect(await focusOf(p), `${name}: focus back after ${how}`).toBe(from)
  }
  await shown()
  const layer = open(p).last()
  expect(await layer.evaluate(el => { const r = el.getBoundingClientRect(); return [r.left, r.right, r.bottom] }), `${name}: its backdrop covers the window`).toEqual([0, vp.width, vp.height])
  await p.keyboard.press('Escape')
  await closed('Escape')
  await shown()
  await p.goBack()
  await closed('Back')
  await shown()
  // Beside it: the corner farthest from the sheet.
  const box = (await open(p).last().locator('.sheet').first().boundingBox())!
  const x = box.x + box.width / 2 > vp.width / 2 ? 12 : vp.width - 12
  const y = phone ? 24 : box.y + box.height / 2 > vp.height / 2 ? 12 : vp.height - 12
  const behind = await p.evaluate(() => location.hash)
  await (phone ? p.touchscreen.tap(x, y) : p.mouse.click(x, y))
  await closed('a press beside it')
  expect(await p.evaluate(() => location.hash), `${name}: the press beside it reached nothing`).toBe(behind)
}

test.skipIf(!ready)('desktop: menus, a card, a picker, a menu over a sheet and the channel column\'s menus', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.messages .message').last().waitFor()
    const message = p.locator('.messages .message').nth(-2)
    await check(p, 'message menu', message, () => message.click({ button: 'right' }), false)
    const author = p.locator('.messages .message .author[role=button]').last()
    await check(p, 'profile card', author, () => author.click(), false)
    const trigger = p.locator(`#m-${pick} .select-trigger`)
    await check(p, 'picker', trigger, () => trigger.click(), false)
    await p.locator('button.emoji-button').first().click()
    await expect.poll(() => open(p).count()).toBe(1)
    const tone = p.locator('.emoji-tone')
    await check(p, 'menu over the emoji picker', tone, () => tone.click(), false)
    await p.keyboard.press('Escape')
    await expect.poll(() => open(p).count()).toBe(0)
    const title = p.locator('.sidebar .side-title')
    await check(p, 'server menu', title, () => title.click(), false)
    // The voice menus under his name: drawn inside the column, they covered only the column, and
    // a press on the chat went through to it with the menu still open.
    const mic = p.getByRole('button', { name: 'Microphone options' })
    await check(p, 'microphone menu', mic, () => mic.click(), false)
    const output = p.getByRole('button', { name: 'Audio output options' })
    await check(p, 'audio output menu', output, () => output.click(), false)
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!ready)('phone: a card, a picker, and a profile over the channel drawer', async () => {
  const p = await f.page('phone', {}, { ios: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.messages .message').last().waitFor()
    const author = p.locator('.messages .message .author[role=button]').last()
    await check(p, 'profile card', author, () => author.tap(), true)
    const trigger = p.locator(`#m-${pick} .select-trigger`)
    await check(p, 'picker', trigger, () => trigger.tap(), true)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header .chat-title').tap()
    await expect.poll(() => open(p).count()).toBe(1)
    await settle(p)
    const drawer = open(p).first()
    await drawer.getByRole('tab', { name: 'Members' }).tap()
    const member = drawer.locator('.member').first()
    await check(p, 'profile over the drawer', member, () => member.tap(), true)
    expect(await open(p).count()).toBe(1)
  } finally { await p.context().close() }
}, 120_000)
