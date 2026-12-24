// Small things done from the message box on a computer: emoji offered by use, and Shift on the + button.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.hub.telemetry.set(false)
}, 60_000)
afterAll(async () => { if (f) await f.stop() })
const box = (p: Page) => p.locator('.composer textarea')
const offered = (p: Page) => p.locator('.suggest [role=option]').allInnerTexts()

test.skipIf(!behaviour)('an emoji he has used is offered first the next time, and a server\'s own is remembered as itself', async () => {
  const p = await f.page('desktop')
  try {
    await p.route('**/client/guilds/*/emojis', r => r.fulfill({ json: [{ id: '900123400', name: 'partyhat', animated: false }] }))
    await f.go(p, `#/c/${f.demo.website.id}`)
    await box(p).pressSequentially(':heart_h')
    await expect.poll(() => offered(p)).toEqual([expect.stringContaining(':heart_hands:')])
    await box(p).press('Enter')
    await box(p).fill('')
    await box(p).pressSequentially(':hea')
    await expect.poll(async () => (await offered(p))[0]).toContain(':heart_hands:')
    await box(p).fill('')
    await box(p).pressSequentially(':partyh')
    await expect.poll(async () => (await offered(p))[0]).toContain(':partyhat:')
    await box(p).press('Enter')
    expect(await box(p).inputValue()).toBe(':partyhat: ')
    expect(await p.evaluate(() => JSON.parse(localStorage.getItem('emoji:recent')!))).toEqual(['<:partyhat:900123400>', '🫶'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a name typed from Discord is its emoji: closed with a colon, offered, and found in the picker', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await box(p).pressSequentially('Shipped :tad')
    await expect.poll(async () => (await offered(p))[0]).toContain(':tada:')
    await box(p).pressSequentially('a: today, at 12:30:45')
    expect(await box(p).inputValue()).toBe('Shipped 🎉 today, at 12:30:45')
    await box(p).fill('')
    await box(p).pressSequentially('Run `x :key: y`')
    expect(await box(p).inputValue()).toBe('Run `x :key: y`')
    await box(p).fill('')
    await p.locator('.composer .emoji-button').click()
    await p.locator('.emoji-picker .search input').fill('thumbsup')
    await expect.poll(() => p.locator('.emoji-picker .emoji-cell').evaluateAll((all) => all.map((e) => e.getAttribute('aria-label')))).toEqual(['thumbs up'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('Shift and a click on + goes straight to the files', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const add = p.getByRole('button', { name: 'Add to message' })
    const chooser = p.waitForEvent('filechooser', { timeout: 5_000 })
    await add.click({ modifiers: ['Shift'] })
    await (await chooser).setFiles({ name: 'picked.txt', mimeType: 'text/plain', buffer: Buffer.from('1') })
    await p.locator('li.upload-tile[aria-label="picked.txt"]').waitFor()
    expect(await add.getAttribute('aria-expanded')).toBe('false')
    await add.click()
    await expect.poll(() => add.getAttribute('aria-expanded')).toBe('true')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a person offered after an @ stands beside their own picture', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await box(p).pressSequentially('@')
    const rows = p.locator('.suggest [role=option]')
    await rows.first().waitFor()
    const seen = await rows.evaluateAll((all) => all.map((row) => ({ words: (row as HTMLElement).innerText, face: row.querySelectorAll('.suggest-glyph .avatar').length, size: row.querySelector('.suggest-glyph')!.getBoundingClientRect().width })))
    const crowds = seen.filter((row) => row.words.includes('Everyone')), people = seen.filter((row) => !row.words.includes('Everyone'))
    expect([crowds.length, people.length].every((n) => n > 0)).toBe(true)
    expect(people.map((row) => [row.face, row.size])).toEqual(people.map(() => [1, 20]))
    expect(crowds.map((row) => row.face)).toEqual(crowds.map(() => 0))
  } finally { await p.context().close() }
}, 60_000)
