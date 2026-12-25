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
    await p.getByRole('heading', { name: 'Delete Thread' }).waitFor()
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
    await expect.poll(() => box.inputValue()).toMatch(/^@\S.* /)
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

test.skipIf(!behaviour)('on a phone a thread\'s menu has what is done most first, Stop on top while its agent works, and the rest under More, a card for each purpose', async () => {
  const th = await f.demo.website.threads.create({ name: 'At work' })
  await th.send('-# ┣ read src/startup.ts')
  await expect.poll(() => f.hub.sessions.summaryOf(th.id)?.state).toBe('busy')
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-header .menu').click()
    const row = p.locator(`[data-nav="${th.id}"][data-thread-activity="busy"]`)
    await row.waitFor()
    await row.dispatchEvent('contextmenu', { button: 2, clientX: 200, clientY: 300 })
    await p.locator('.sheet-item').first().waitFor()
    const cards = () => p.locator('.sheet-group').evaluateAll((all) => all.map((g) => [...g.querySelectorAll('.sheet-item-text')].map((t) => t.firstChild!.textContent!)))
    expect(await cards()).toEqual([['Stop the run'], ['Change model', 'Give to my agent…'], ['Mute Thread', 'Close Thread', 'Rename'], ['More']])
    // They are in reach as the sheet opens, without a scroll.
    expect(await p.getByRole('menuitem', { name: 'More', exact: true }).evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight)).toBe(true)
    // The server's picture, with what the agent does on its corner.
    expect(await p.locator('.sheet-badge .st.busy').count()).toBe(1)
    expect(await p.locator('.sheet-badge .sheet-guild').count()).toBe(1)
    await p.getByRole('menuitem', { name: 'More', exact: true }).click()
    await p.getByRole('menuitem', { name: 'Select' }).waitFor()
    const rest = await cards()
    expect(rest[0]).toEqual([expect.stringMatching(/^Mark /), 'Add to Favorites', 'Select'])
    expect(rest.at(-1)!.at(-1)).toBe('Delete Thread')
    expect(rest.flat()).not.toContain('Stop the run')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('on a phone a channel\'s and a server\'s menu have a card for each purpose, in the order of Discord\'s own', async () => {
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-header .menu').click()
    const cards = async (selector: string) => {
      await p.locator(selector).dispatchEvent('contextmenu', { button: 2, clientX: 200, clientY: 300 })
      await p.locator('.sheet-item').first().waitFor()
      const all = await p.locator('.sheet-group').evaluateAll((groups) => groups.map((g) => [...g.querySelectorAll('.sheet-item-text')].map((t) => t.firstChild!.textContent!)))
      await p.keyboard.press('Escape')
      await p.locator('.sheet-layer').waitFor({ state: 'detached' })
      return all
    }
    const channel = await cards(`.sidebar [data-nav="${f.demo.website.id}"]`)
    expect(channel.slice(0, 2)).toEqual([['Invite to Server', 'Pin Channel to Top', 'Copy Link'], [expect.stringMatching(/^Mark /), 'Mute Channel', 'Notification Settings']])
    expect(channel[2]![0]).toBe('Threads')
    expect(channel).toHaveLength(5)
    expect(channel.at(-1)).toEqual(['Delete Channel'])
    await p.locator('.side-title').click()
    await p.locator('.sheet-item').first().waitFor()
    const server = await p.locator('.sheet-group').evaluateAll((groups) => groups.map((g) => [...g.querySelectorAll('.sheet-item-text')].map((t) => t.firstChild!.textContent!)))
    expect(server.at(-1)).toEqual(['Collapse All Categories', 'Hide Muted Channels'])
    expect(server).toHaveLength(3)
  } finally { await p.context().close() }
}, 60_000)

for (const theme of ['vocorum', 'dark', 'ash', 'onyx', 'light']) {
  test.skipIf(!behaviour)(`a server without a picture has its letters on a tile one can see at the head of a menu (${theme})`, async () => {
    const p = await f.page('phone', { theme })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.locator('.chat-header .menu').click()
      await p.locator(`.sidebar [data-nav="${f.demo.website.id}"]`).dispatchEvent('contextmenu', { button: 2, clientX: 200, clientY: 300 })
      await p.locator('.sheet-badge .sheet-guild').waitFor()
      const [tile, sheet] = await p.evaluate(() => ['.sheet-badge .sheet-guild', '.sheet-layer .sheet'].map((s) => getComputedStyle(document.querySelector(s)!).backgroundColor.match(/[\d.]+/g)!.slice(0, 3).map(Number)))
      expect(Math.max(...tile!.map((v, i) => Math.abs(v - sheet![i]!))), `${tile} on ${sheet}`).toBeGreaterThanOrEqual(12)
    } finally { await p.context().close() }
  }, 60_000)
}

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
