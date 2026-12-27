// Discord's Appearance setting "Time format": Auto (the default, as the device's language writes times),
// 12-hour or 24-hour, saved on this device. Every time the app writes follows it: here a message's time
// and the new messages bar's "since". A computer switches it live in Settings > Appearance; a phone, as
// a browser and as the app, reads what is saved. Auto follows the language: en-US 12-hour, en-GB 24-hour.

import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import type { Message, TextChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { pairedDevice, type TestDevice } from './helpers.ts'
import { behaviour, MODES, startFold, type AppMode, type Fold } from './fold-kit.ts'

let f: Fold
let reader: TestDevice
let made = 0
// A window left open at the channel's end keeps reading it: each test closes its windows, failed or not.
const windows = new Set<Page>()
afterEach(async () => { for (const p of windows) await p.context().close().catch(() => {}); windows.clear() })

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  reader = await pairedDevice(f.hub, 'reader')
}, 240_000)
afterAll(async () => { if (behaviour) await f.stop() })

const TWELVE = '\\d{1,2}:\\d{2}\\s[AP]M'
const TWENTY_FOUR = '\\d{2}:\\d{2}'

// A channel read up to its third message: it opens there, under the bar that counts what came after it. On a
// phone the bar stays only while more is new than is loaded. A read place only moves forward, so each window
// has a channel of its own.
async function open(size: 'desktop' | 'phone', timeFormat: string, locale: string, mode: AppMode = {}) {
  const channel = (await f.demo.kimaki.guild.channels.create({ name: `time-format-${made++}`, parent: f.demo.kimaki.parentId })) as TextChannel
  const sent: Message[] = []
  for (let i = 0; i < (size === 'phone' ? 173 : 29); i++) sent.push(await channel.send(`Reading ${i}\nA second line for reading ${i}.\nA third line, so the new ones run past a screen.`))
  await reader.json('/client/read', { method: 'PUT', json: { read: { [channel.id]: sent[2]!.id } } })
  const p = await f.page(size, { timeFormat }, { locale, ...(size === 'phone' && { touch: true, ...mode }) })
  windows.add(p)
  await f.go(p, `#/c/${channel.id}`)
  await p.locator('.chat-history .message', { hasText: 'Reading 28' }).waitFor()
  await p.locator('.new-bar').waitFor()
  return p
}

async function expectTimes(p: Page, shape: string) {
  await expect.poll(() => p.locator('.chat-history .message-time').first().innerText()).toMatch(new RegExp(`^${shape}$`))
  await expect.poll(() => p.locator('.new-bar-jump').innerText()).toMatch(new RegExp(`^(26|149\\+) new messages since ${shape}$`))
}

// FILM_STILLS=<folder>: the phone's chat in each format and theme, and Appearance's Time format on a computer.
const stills = process.env['FILM_STILLS']

const dialog = (p: Page) => p.getByRole('dialog', { name: 'Settings' })
async function choose(p: Page, label: string) {
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('button', { name: 'User settings' }).click()
  await dialog(p).locator('.settings-nav-item', { hasText: /^Appearance$/ }).first().click()
  const group = dialog(p).getByRole('radiogroup', { name: 'Time format' })
  if (stills) { await group.scrollIntoViewIfNeeded(); await p.screenshot({ path: `${stills}/x095-appearance-before-${label}.png` }) }
  await group.locator('label', { hasText: new RegExp(`^${label}$`) }).click()
  expect(await group.getByRole('radio', { name: label, exact: true }).isChecked()).toBe(true)
  await p.keyboard.press('Escape')
  await dialog(p).waitFor({ state: 'detached' })
}

test.skipIf(!behaviour)('a computer: Auto by default, then each choice in Appearance rewrites the times at once and is kept on this device', async () => {
  const p = await open('desktop', 'auto', 'en-US')
  await expectTimes(p, TWELVE)
  await choose(p, '24-hour')
  await expectTimes(p, TWENTY_FOUR)
  expect(await p.evaluate(() => localStorage.getItem('timeFormat'))).toBe('24')
  await choose(p, '12-hour')
  await expectTimes(p, TWELVE)
  expect(await p.evaluate(() => localStorage.getItem('timeFormat'))).toBe('12')
  await choose(p, 'Auto')
  await expectTimes(p, TWELVE)
  expect(await p.evaluate(() => localStorage.getItem('timeFormat'))).toBe(null)
  // The page shows the choice it reads.
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('button', { name: 'User settings' }).click()
  await dialog(p).locator('.settings-nav-item', { hasText: /^Appearance$/ }).first().click()
  expect(await dialog(p).getByRole('radio', { name: 'Auto', exact: true }).isChecked()).toBe(true)
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('a computer: Auto follows the language, 24-hour in en-GB; 12-hour holds there too', async () => {
  const p = await open('desktop', 'auto', 'en-GB')
  await expectTimes(p, TWENTY_FOUR)
  await choose(p, '12-hour')
  await expectTimes(p, '\\d{1,2}:\\d{2}\\s[ap]m')
  await p.context().close()
}, 90_000)

for (const [name, mode] of MODES)
  test.skipIf(!behaviour)(`a phone as ${name}: Auto, 12-hour and 24-hour as saved on the device`, async () => {
    for (const [format, locale, shape] of [['auto', 'en-US', TWELVE], ['auto', 'en-GB', TWENTY_FOUR], ['12', 'en-US', TWELVE], ['24', 'en-US', TWENTY_FOUR]] as const) {
      const p = await open('phone', format, locale, mode)
      await expectTimes(p, shape)
      if (stills && mode.ios) await p.screenshot({ path: `${stills}/x095-phone-${format}-${locale}.png` })
      await p.context().close()
    }
  }, 120_000)

// The app's words are English, so its days and months are too, whatever the browser speaks: in the order of that
// language's own dates, and on its own clock.
for (const [locale, shape, day] of [
  ['de-DE', TWENTY_FOUR, /^\w+day,? \d{1,2} \w+ \d{4} at \d{2}:\d{2}$/],
  ['ar-EG', '\\d{1,2}:\\d{2}\\s[ap]m', /^\w+day,? \d{1,2} \w+ \d{4} at \d{1,2}:\d{2}\s[ap]m$/],
  ['ja-JP', TWENTY_FOUR, /^\w+day, \w+ \d{1,2}, \d{4} at \d{2}:\d{2}$/],
] as const) test.skipIf(!behaviour)(`a computer whose browser speaks ${locale}: its clock, and days and months in English`, async () => {
  const p = await open('desktop', 'auto', locale)
  await expectTimes(p, shape)
  expect(await p.locator('.chat-history .message-time').first().getAttribute('title')).toMatch(day)
  // Nor a month, a figure or a word of that language anywhere else on the page.
  expect((await p.locator('body').innerText()).match(/[\u0600-\u06ff\u3040-\u30ff\u4e00-\u9fff]+|\b(?:Dezember|Dez|Sonntag|Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag|Uhr)\b/g)).toBeNull()
})
