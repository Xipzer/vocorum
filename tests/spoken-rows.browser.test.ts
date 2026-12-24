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
