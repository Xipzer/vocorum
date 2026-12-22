// The menus of what stands beside the messages: the rows of the channel list and the people in a chat.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const items = async (p: Page) => (await p.locator('.sheet-item').allInnerTexts()).map((x) => x.split('\n')[0]!.trim())
const pick = (p: Page, name: string) => p.getByRole('menuitem', { name, exact: true }).click()

test.skipIf(!behaviour)('Mark As Read on the open thread ends a Mark Unread', async () => {
  const p = await f.page('desktop')
  try {
    const id = f.demo.thread.id
    await f.go(p, `#/c/${id}`)
    const row = p.locator(`.sidebar [data-nav="${id}"]`)
    const last = p.locator('.message .markdown').last()
    await last.click({ button: 'right' })
    await pick(p, 'Mark Unread')
    await expect.poll(() => row.getAttribute('class')).toMatch(/\bunread\b/)
    await row.click({ button: 'right' })
    await pick(p, 'Mark As Read')
    await expect.poll(() => row.getAttribute('class')).not.toMatch(/\bunread\b/)
    // Kept: the hub has it read for the next window too.
    await expect.poll(async () => {
      const s = await p.evaluate(() => fetch('/client/state').then((r) => r.json()))
      return BigInt(s.read?.[id] ?? 0) >= BigInt([...s.threads].find((t: { id: string }) => t.id === id).last_message_id)
    }).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a read row offers Mark Unread; thread and category menus end in Delete, which asks first', async () => {
  const p = await f.page('desktop')
  try {
    const id = f.demo.thread.id
    await f.go(p, `#/c/${id}`)
    await p.locator('.message .markdown').last().waitFor()
    await f.go(p, `#/c/${f.demo.website.id}`)
    const row = p.locator(`.sidebar [data-nav="${id}"]`)
    const open = async () => { await row.click({ button: 'right' }); await p.locator('.sheet-item').first().waitFor(); return items(p) }
    if ((await open())[0] === 'Mark As Read') { await pick(p, 'Mark As Read'); await expect.poll(async () => { await p.keyboard.press('Escape'); return (await open())[0] }).toBe('Mark Unread') }
    await pick(p, 'Mark Unread')
    await expect.poll(() => row.getAttribute('class')).toMatch(/\bunread\b/)
    const menu = await open()
    expect(menu[0]).toBe('Mark As Read')
    expect(menu).toContain('Delete Thread')
    await pick(p, 'Delete Thread')
    await p.getByRole('heading', { name: 'Delete thread' }).waitFor()
    await p.keyboard.press('Escape')
    await p.locator('.category-name', { hasText: 'workstation' }).click({ button: 'right' })
    expect(await items(p)).toContain('Delete Category')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a chat marked unread from its row is read when he opens it and reaches its end', async () => {
  const p = await f.page('desktop')
  try {
    const id = f.demo.thread.id
    const row = p.locator(`.sidebar [data-nav="${id}"]`)
    const unread = async () => /\bunread\b/.test((await row.getAttribute('class')) ?? '')
    const box = p.locator('.app > .chat .chat-history')
    await f.go(p, `#/c/${id}`)
    await p.locator('.message .markdown').last().waitFor()
    await box.hover()
    const toEnd = async () => { for (let i = 0; i < 40 && await unread(); i++) { await p.mouse.wheel(0, 600); await p.waitForTimeout(50) } }
    await toEnd()
    expect(await unread()).toBe(false)
    await p.evaluate((to) => { location.hash = to }, `#/c/${f.demo.website.id}`)
    await row.click({ button: 'right' })
    await pick(p, 'Mark Unread')
    await expect.poll(unread).toBe(true)
    await row.click()
    await p.locator('.message .markdown').last().waitFor()
    await box.hover()
    await toEnd()
    expect(await unread()).toBe(false)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a right click on a name is that person\'s menu: in a message, on a mention and in the member list', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const author = p.locator('.message .author[role=button]').first()
    const box = p.locator('.composer textarea').first()
    await author.click({ button: 'right' })
    expect(await items(p)).toEqual(expect.arrayContaining(['Profile', 'Mention']))
    expect(await items(p)).not.toContain('Reply')
    await pick(p, 'Mention')
    await expect.poll(() => box.inputValue()).toMatch(/^(<@\d+>|@\S+) /)
    await box.fill('')
    await author.click({ button: 'right' })
    await pick(p, 'Profile')
    await p.locator('.profile-name').waitFor()
    await p.keyboard.press('Escape')
    // The words of the message keep the message's own menu.
    await p.locator('.message .markdown').first().click({ button: 'right' })
    expect(await items(p)).toContain('Reply')
    await p.keyboard.press('Escape')
    await f.go(p, `#/c/${f.demo.website.id}`)
    if (!await p.locator('.member').count()) await p.getByRole('button', { name: /members/i }).first().click()
    await p.locator('.member').first().click({ button: 'right' })
    expect(await items(p)).toContain('Profile')
  } finally { await p.context().close() }
}, 60_000)

// Last in this file: the demo's thread is gone after it.
test.skipIf(!behaviour)('deleting the open thread leads to its channel, and deleting the open channel to the first of its server', async () => {
  const p = await f.page('desktop')
  try {
    const gone = async (id: string, item: string, kind: string) => {
      await f.go(p, `#/c/${id}`)
      const name = await p.evaluate(async (at) => {
        const s = await fetch('/client/state').then((r) => r.json())
        return [...s.threads, ...s.channels].find((c: { id: string }) => c.id === at).name as string
      }, id)
      await p.locator(`.sidebar [data-nav="${id}"]`).click({ button: 'right' })
      await pick(p, item)
      await p.getByRole('textbox', { name: `Type the ${kind} name to confirm` }).fill(name)
      await p.getByRole('button', { name: `Delete ${kind}` }).last().click()
    }
    await gone(f.demo.thread.id, 'Delete Thread', 'thread')
    await expect.poll(() => p.evaluate(() => location.hash)).toMatch(new RegExp(`^#/c/${f.demo.kimaki.id}\\b`))
    await gone(f.demo.website.id, 'Delete Channel', 'channel')
    await expect.poll(() => p.evaluate(() => location.hash)).toMatch(/^#\/c\/\d+/)
    await expect.poll(() => p.evaluate(() => location.hash)).not.toContain(f.demo.website.id)
    await p.locator('.app > .chat .chat-history').waitFor()
  } finally { await p.context().close() }
}, 60_000)
