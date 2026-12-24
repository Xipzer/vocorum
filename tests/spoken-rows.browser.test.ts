// What a screen reader says of the lists, beyond the words on them: which row is open, which is unread, whose panel it is.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

test.skipIf(!behaviour)('a channel says that it is open and that it is unread; a panel says its name; a letter for a picture says nothing', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const website = p.locator(`.channel[data-nav="${f.demo.website.id}"]`), kimaki = p.locator(`.channel[data-nav="${f.demo.kimaki.id}"]`)
    await f.demo.website.send('Something new')
    await expect.poll(() => website.getAttribute('aria-description')).toBe('Unread messages')
    await website.click()
    await expect.poll(() => website.getAttribute('aria-current')).toBe('page')
    await expect.poll(() => website.getAttribute('aria-description')).toBe(null)
    expect(await kimaki.getAttribute('aria-current')).toBe(null)
    expect(await p.locator('.message .avatar').evaluateAll((all) => all.filter((e) => e.textContent && !e.closest('[aria-hidden=true]')).length)).toBe(0)
    for (const name of ['Agents', 'Machines', 'Inbox']) {
      await p.getByRole('button', { name: new RegExp(`^${name}`) }).first().click()
      const panel = p.getByRole('complementary', { name })
      await panel.waitFor()
      if (name === 'Agents') await panel.getByRole('button', { name: /^Fix footer on short turns ?, ?kimaki/ }).waitFor()
      await p.keyboard.press('Escape')
      await panel.waitFor({ state: 'detached' })
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a phone has no edge of a column to drag, seen or said', async () => {
  const p = await f.page('phone', {}, { ios: true })
  try {
    await f.go(p, '#/channels')
    await p.locator('.channel').first().waitFor()
    expect(await p.getByRole('separator', { name: /drag to resize/ }).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('what opens says what it is: a message\'s menu, a panel\'s title, his own card, the groups of Settings, the list of keys', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.message').last().click({ button: 'right' })
    const menu = p.getByRole('menu', { name: /./ })
    await menu.waitFor()
    // A menu holds its own kind alone: a plain button in it is not counted among its items.
    expect(await menu.getByRole('menuitemcheckbox', { name: /^React / }).count()).toBeGreaterThan(0)
    expect(await menu.getByRole('button').count()).toBe(0)
    await p.keyboard.press('Escape')
    await p.getByRole('button', { name: /^Inbox/ }).first().click()
    await p.getByRole('complementary', { name: 'Inbox' }).getByRole('heading', { name: /^Inbox/ }).waitFor()
    await p.keyboard.press('Escape')
    await p.locator('.user-panel-me').click()
    await p.getByRole('dialog', { name: 'Your profile' }).getByRole('button', { name: 'Accent colour' }).click()
    expect(await p.getByRole('group', { name: 'Accent colour' }).getByRole('button', { pressed: true }).count()).toBe(1)
    await p.keyboard.press('Escape')
    await p.keyboard.press('Control+/')
    expect(await p.getByRole('dialog', { name: 'Keyboard shortcuts' }).getByRole('listitem').count()).toBeGreaterThan(20)
    await p.keyboard.press('Escape')
    await p.keyboard.press('Control+,')
    await p.getByRole('group', { name: 'User Settings' }).getByRole('button', { name: 'My Account' }).waitFor()
  } finally { await p.context().close() }
}, 60_000)
