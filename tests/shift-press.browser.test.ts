// Shift held as he presses: on Discord it deletes a message at once. A browser takes the same Shift for "select from the
// caret to here", and lit up half the chat with its box as he right-clicked.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

const FIRST = 'A first line of the agent, long enough to press on.', SECOND = 'A second line, just as long as the first one was.'
async function scene() {
  const thread = await f.demo.website.threads.create({ name: 'Held with Shift' })
  await thread.send(FIRST)
  const second = await thread.send(SECOND)
  const p = await f.page('desktop')
  await f.go(p, `#/c/${thread.id}`)
  const row = p.locator(`#m-${second.id}`)
  await row.getByText(SECOND).waitFor()
  return { p, thread, second, row, there: async () => (await thread.messages.fetch()).has(second.id) }
}
/** The caret as a click in the text leaves it, in the first message. */
const caret = (p: Page, to = 0) => p.getByText(FIRST).evaluate((el, to) => {
  const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!
  getSelection()!.setBaseAndExtent(words, 0, words, to)
}, to)
const selected = (p: Page) => p.evaluate(() => getSelection()!.toString())
const menu = (p: Page) => p.locator('.sheet-layer [role=menu], .sheet-layer .sheet')
const gone = (p: Page) => expect.poll(() => p.locator('.sheet-layer').count()).toBe(0)

test.skipIf(!behaviour)(`Shift with a right click, or on a control, selects no text (${engine})`, async () => {
  const { p, row } = await scene()
  type Press = NonNullable<Parameters<typeof row.click>[0]>
  const left: Press = { modifiers: ['Shift'] }, right: Press = { ...left, button: 'right' }
  const places = [
    ['a message', row.getByText(SECOND), right],
    ['who wrote it', p.locator('.message .author:visible').last(), right],
    ['a channel', p.locator('.channel-list .channel:visible').first(), right],
    ['the title', p.locator('.chat-title:visible'), right],
    ['a server', p.locator('.rail [data-press]:visible').first(), right],
    ['a button of the header', p.locator('.chat-header').getByRole('button', { name: 'Notification Settings' }), left],
  ] as const
  const lit: string[] = []
  for (const [name, at, how] of places) {
    await caret(p)
    await at.click(how)
    await menu(p).first().waitFor()
    if (await selected(p)) lit.push(name)
    await p.keyboard.press('Escape')
    await gone(p)
  }
  await caret(p)
  await row.hover()
  await p.keyboard.down('Shift')
  await row.locator('.message-actions').getByRole('button', { name: 'Copy Message Link' }).click()
  await p.keyboard.up('Shift')
  if (await selected(p)) lit.push('the bar over a message')
  expect(lit).toEqual([])
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)(`what he selected himself stays, and Shift still selects in a text (${engine})`, async () => {
  const { p } = await scene()
  await caret(p, 12)
  await p.getByText(FIRST).click({ button: 'right', modifiers: ['Shift'], position: { x: 30, y: 8 } })
  await menu(p).first().waitFor()
  expect(await selected(p)).toBe('A first line')
  await p.keyboard.press('Escape')
  await gone(p)
  // In one message: Safari lets go of the text as the focus moves to another row.
  await p.getByText(FIRST).click({ position: { x: 30, y: 8 } })
  await caret(p)
  await p.getByText(FIRST).click({ modifiers: ['Shift'], position: { x: 90, y: 8 } })
  expect(await selected(p)).toMatch(/^A first li/)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)(`Delete Message with Shift at the press asks nothing and leaves Undo; without it asks (${engine})`, async () => {
  const { p, row, there } = await scene()
  const open = async (shift: boolean) => {
    await row.getByText(SECOND).click({ button: 'right', ...(shift && { modifiers: ['Shift' as const] }) })
    return p.getByRole('menuitem', { name: 'Delete Message' })
  }
  const question = p.getByText('Delete message?')
  // Shift counts as he presses the row, not as the menu opened.
  await (await open(true)).click()
  await question.waitFor()
  await p.keyboard.press('Escape')
  await gone(p)
  await (await open(false)).click({ modifiers: ['Shift'] })
  await row.getByRole('button', { name: 'Undo' }).click()
  await row.getByText(SECOND).waitFor()
  expect(await question.count()).toBe(0)
  await (await open(true)).click({ modifiers: ['Shift'] })
  await row.getByRole('button', { name: 'Undo' }).waitFor()
  expect(await question.count()).toBe(0)
  expect(await there()).toBe(true)
  await expect.poll(there, { timeout: 12_000 }).toBe(false)
  await row.waitFor({ state: 'detached' })
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)(`the Delete key with Shift, and Pin Message with Shift, ask nothing either (${engine})`, async () => {
  const { p, row, second } = await scene()
  await row.focus()
  await p.keyboard.press('Shift+Delete')
  await row.getByRole('button', { name: 'Undo' }).click()
  await row.getByText(SECOND).click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Pin Message', exact: true }).click({ modifiers: ['Shift'] })
  await expect.poll(async () => (await second.fetch(true)).pinned).toBe(true)
  expect(await p.getByText(/^(Pin|Delete) message\?$/).count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)(`Shift held before the pointer comes: each message he passes has the bar for it (${engine})`, async () => {
  const { p, row } = await scene()
  const first = p.locator('.message').filter({ hasText: FIRST })
  await p.locator('.chat-title').hover()
  // Once, as a Mac says it: only Windows and Linux repeat a held Shift.
  await p.keyboard.down('Shift')
  for (const message of [first, row, first]) {
    await message.hover()
    await message.locator('.message-actions.shift').waitFor({ timeout: 3000 })
  }
  await p.keyboard.up('Shift')
  await first.locator('.message-actions:not(.shift)').waitFor({ timeout: 3000 })
  await p.context().close()
}, 60_000)
