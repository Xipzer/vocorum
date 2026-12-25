// Small things done from the message box on a computer: emoji offered by use, and Shift on the + button.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { snowflake } from '../src/config.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, elsewhere: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.hub.telemetry.set(false)
  const garden = await f.hub.store.addGuild('Laptop Room'), { channel } = f.hub.twin.prisma
  await f.hub.reload()
  const general = (await channel.findMany({ where: { guildId: garden.id, type: 0 } }))[0]!
  elsewhere = (await channel.create({ data: { id: snowflake(), guildId: garden.id, parentId: general.id, type: 11, name: 'Ferry Login Page' } })).id
  await f.demo.website.threads.create({ name: 'Ferry tickets' })
  await f.hub.reload()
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

test.skipIf(!behaviour)('names closed before the list of them is here are their emoji once it is, and the caret stays', async () => {
  const p = await f.page('desktop')
  try {
    const here = Promise.withResolvers<void>()
    await p.route('**/emoji-*.json', async (r) => { await here.promise; await r.continue() })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await box(p).pressSequentially('Shipped :tada: and :joy: at 12:30:45, now')
    await box(p).press('ArrowLeft')
    expect(await box(p).inputValue()).toBe('Shipped :tada: and :joy: at 12:30:45, now')
    here.resolve()
    await expect.poll(() => box(p).inputValue()).toBe('Shipped 🎉 and 😂 at 12:30:45, now')
    await p.keyboard.type('n')
    expect(await box(p).inputValue()).toBe('Shipped 🎉 and 😂 at 12:30:45, nonw')
    await box(p).fill('')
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

for (const [name, size, how] of [['a narrow window', { width: 700, height: 800 }, {}], ['a computer', 'desktop', {}], ['a phone', 'phone', { touch: true, ios: true }]] as const)
  test.skipIf(!behaviour)(`${name}: an offered row's picture stands on the middle of its name`, async () => {
    const p = await f.page(size, {}, how)
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      for (const typed of [':smi', '#w', '@']) {
        await box(p).fill('')
        await box(p).pressSequentially(typed)
        await p.locator('.suggest [role=option]').first().waitFor()
        const off = await p.locator('.suggest [role=option]').evaluateAll((rows) => rows.map((row) => {
          const middle = (e: Element) => { const b = e.getBoundingClientRect(); return b.top + b.height / 2 }
          return Math.abs(middle(row.querySelector('.suggest-glyph')!) - middle(row.querySelector('.slash-name')!))
        }))
        expect(Math.max(...off), typed).toBeLessThanOrEqual(1)
      }
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('# offers the threads of his other servers too, this server first, and the one picked is sent as itself', async () => {
  for (const size of ['desktop', 'phone'] as const) {
    const p = await f.page(size)
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await box(p).pressSequentially('#ferry')
      await expect.poll(async () => (await offered(p)).map((row) => row.split('\n').filter(Boolean).slice(-2))).toEqual([['Ferry tickets', 'website'], ['Ferry Login Page', 'general · Laptop Room']])
      if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/hash-${size}.png` })
      await box(p).fill('Ask ')
      // Written without the space.
      await box(p).pressSequentially('#ferrylogin')
      await p.locator('.suggest [role=option]').filter({ hasText: 'Ferry Login Page' }).click()
      expect(await box(p).inputValue()).toBe('Ask #Ferry Login Page ')
      await box(p).pressSequentially(`if the link expires ${size}`)
      if (size === 'desktop') await box(p).press('Enter')
      else await p.locator('.composer button[aria-label^="Send"]').first().click()
      await expect.poll(async () => (await f.hub.twin.prisma.message.findMany({ where: { channelId: f.demo.website.id } })).map((m) => m.content)).toContain(`Ask <#${elsewhere}> if the link expires ${size}`)
    } finally { await p.context().close() }
  }
}, 90_000)
