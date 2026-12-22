// A menu with more rows than there is room for (Xipz's picture of 22 Dec: the Workspace's list lay under the title bar of
// the app for Windows, its first row cut, and over the message box). It hangs from its control, whole, and scrolls.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { AttachmentBuilder, type Message, type ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold, work: ThreadChannel, last: Message
beforeAll(async () => {
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Many files' })
  for (let i = 1; i <= 24; i++) last = await work.send({ content: `Note ${i}.`, files: [new AttachmentBuilder(Buffer.from(`# Note ${i}\n\nWords.`), { name: `${String.fromCharCode(96 + i).repeat(3)}-note.md` })] })
}, 120_000)
afterAll(async () => { await f?.stop() })

// The app for Windows: its own bar, 32 high, over the page.
const titled = (p: Page) => p.evaluate(() => { document.documentElement.dataset['chrome'] = 'windows' })
const placed = (p: Page) => p.locator('.sheet[role=menu], .wsl-sheet').first().evaluate(async (el) => {
  await Promise.allSettled(document.getAnimations().map((a) => a.finished))
  const list = el.querySelector('.wsl-scroll') ?? el
  const r = el.getBoundingClientRect(), row = el.querySelector('.sheet-item')!.getBoundingClientRect()
  return { top: r.top, bottom: r.bottom, first: row.top >= r.top && row.bottom <= r.bottom, scrolled: list.scrollTop, more: list.scrollHeight > list.clientHeight }
})

for (const height of [1028, 720]) test(`the Workspace's list, ${height} high: under its title, its first row whole, clear of the message box`, async () => {
  const p = await f.page({ width: 1440, height }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${work.id}`)
    await p.locator(`#m-${last.id}`).waitFor()
    await titled(p)
    await p.locator('.chat-header').getByRole('button', { name: 'Workspace' }).click()
    const title = p.locator('.wsp-title')
    await title.click()
    const at = await placed(p)
    const under = await title.evaluate((el) => el.getBoundingClientRect().bottom)
    const box = await p.locator('.app > .chat .footer').evaluate((el) => el.getBoundingClientRect().top)
    expect(at).toMatchObject({ first: true, scrolled: 0, more: true })
    expect(Math.round(at.top - under)).toBe(8)
    expect(at.bottom).toBeLessThanOrEqual(box)
    if (process.env['LOOK']) await p.screenshot({ path: `${process.env['LOOK']}/menu-${height}-${engine}.png` })
  } finally { await p.context().close() }
}, 60_000)

test('at the pointer, in a window too low for it: never under the title bar', async () => {
  const p = await f.page({ width: 1200, height: 420 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${work.id}`)
    await p.locator(`#m-${last.id}`).waitFor()
    await titled(p)
    await p.locator(`#m-${last.id} .markdown`).first().click({ button: 'right' })
    const at = await placed(p)
    expect(at).toMatchObject({ first: true, scrolled: 0 })
    expect(at.top).toBeGreaterThanOrEqual(40)
    expect(at.bottom).toBeLessThanOrEqual(412)
  } finally { await p.context().close() }
}, 60_000)
