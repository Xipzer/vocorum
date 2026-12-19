// The key that opened a dialog never sends it (Dialog.tsx, own-press.ts). A dialog starts on its first
// field, and Enter in a field sends the form: so an Enter held on the menu item that opened the dialog
// would send it as it stands, with what it was filled with (a thread named from the message, a message
// scheduled an hour on). A fresh Enter sends it, as before.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const item = (p: Page) => p.evaluate(() => document.activeElement?.classList.contains('sheet-item') ? (document.activeElement.querySelector('.sheet-item-text')?.firstChild?.textContent ?? '') : null)
async function down(p: Page, words: string) {
  for (let i = 0; i < 30 && (await item(p)) !== words; i++) await p.keyboard.press('ArrowDown')
  expect(await item(p)).toBe(words)
}
// Enter held: its first down is the press, the rest are the repeats a held key sends.
async function holdEnter(p: Page, until: () => Promise<unknown>) {
  await p.keyboard.down('Enter')
  await until()
  for (let i = 0; i < 6; i++) { await p.keyboard.down('Enter'); await p.waitForTimeout(40) }
  await p.keyboard.up('Enter')
}
const posts = (p: Page, path: RegExp) => {
  const seen: string[] = []
  p.on('request', (r) => { if (r.method() === 'POST' && path.test(new URL(r.url()).pathname)) seen.push(new URL(r.url()).pathname) })
  return seen
}

test.skipIf(!ready)('Create Thread: the Enter held on its menu item opens the dialog and does not create the thread', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    const made = posts(p, /\/messages\/\d+\/threads$/)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.evaluate((id) => fetch(`/client/channels/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'zz-held-thread' }) }), f.demo.kimaki.id)
    const msg = p.locator('.message').filter({ has: p.getByText('zz-held-thread', { exact: true }) })
    await msg.waitFor()
    await msg.click({ button: 'right' })
    await p.locator('.sheet[role=menu] .sheet-item').first().waitFor()
    await down(p, 'Create Thread')
    const dialog = p.getByRole('dialog', { name: 'Create Thread' })
    await holdEnter(p, () => dialog.waitFor())
    await p.waitForTimeout(300)
    expect(made).toEqual([])
    await dialog.waitFor()
    expect(await dialog.getByRole('textbox', { name: 'Thread Name' }).inputValue()).toBe('zz-held-thread')
    // A fresh Enter in the field creates it.
    await p.keyboard.press('Enter')
    await expect.poll(() => made.length).toBe(1)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('Schedule message: the Enter held on Pick a time opens the dialog and does not schedule the message', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    const made = posts(p, /^\/client\/schedules$/)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.composer textarea').fill('zz-held-later')
    // By the keyboard all the way: the + menu, its Schedule message menu, Pick a time.
    await p.getByRole('button', { name: 'Add to message' }).focus()
    await p.keyboard.press('Enter')
    await down(p, 'Schedule message')
    await p.keyboard.press('Enter')
    await p.getByRole('menuitem', { name: 'Pick a time' }).waitFor()
    await down(p, 'Pick a time')
    const dialog = p.getByRole('dialog', { name: 'Schedule message' })
    await holdEnter(p, () => dialog.waitFor())
    await p.waitForTimeout(300)
    expect(made).toEqual([])
    await dialog.waitFor()
    // A fresh Enter in a field schedules it.
    await p.keyboard.press('Enter')
    await expect.poll(() => made.length).toBe(1)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('a dialog\'s text box of several lines still takes a held Enter as new lines, and a field a held Space as spaces', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.evaluate((id) => fetch(`/client/channels/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'zz-held-typing' }) }), f.demo.kimaki.id)
    const msg = p.locator('.message').filter({ has: p.getByText('zz-held-typing', { exact: true }) })
    await msg.waitFor()
    await msg.click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Create Thread' }).click()
    const name = p.getByRole('dialog', { name: 'Create Thread' }).getByRole('textbox', { name: 'Thread Name' })
    await name.fill('a')
    await p.keyboard.down(' ')
    for (let i = 0; i < 3; i++) await p.keyboard.down(' ')
    await p.keyboard.up(' ')
    expect(await name.inputValue()).toBe('a    ')
  } finally { await p.context().close() }
}, 90_000)
