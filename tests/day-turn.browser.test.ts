// A page stands open for days. As the day turns, "Today" over what is on it becomes "Yesterday" by itself, and as the device comes
// to another time zone every hour is that zone's (web/src/day-turn.ts): in a chat, whose rows are drawn once and kept, and in what
// was found.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Message, TextChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold, chat: TextChannel, said: Message
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  chat = await f.demo.kimaki.guild.channels.create({ name: 'night-boat', type: 0 }) as TextChannel
  said = await chat.send('the rhubarb is ready')
}, 240_000)
afterAll(async () => { if (behaviour) await f.stop() })

const MIN = 60_000
async function open(phone: boolean, at: number) {
  const p = await f.page(phone ? { width: 440, height: 956 } : { width: 1440, height: 900 }, {}, { touch: phone, ios: phone })
  await p.clock.install({ time: at })
  await f.go(p, `#/c/${chat.id}`)
  await p.locator(`#m-${said.id}`).waitFor()
  return p
}
const line = async (p: Page) => (await p.locator('.app > .chat .day-divider').last().innerText()).trim()
const head = (p: Page) => p.locator(`#m-${said.id} .message-time`).first().innerText()

for (const phone of [false, true]) test.skipIf(!behaviour)(`left open over midnight: ${phone ? 'phone' : 'computer'}`, async () => {
  const p = await open(phone, new Date(said.createdTimestamp).setHours(24, 0, 0, 0) - 2 * MIN)
  try {
    if (!phone) {
      await p.keyboard.press('Control+f')
      await p.keyboard.type('rhubarb')
      await p.keyboard.press('Enter')
      await p.locator(`.result[data-result="${said.id}"]`).waitFor()
    }
    const found = () => phone ? null : p.locator(`.result[data-result="${said.id}"] time`).innerText()
    const hour = await head(p)
    expect(await line(p)).toMatch(/^today$/i)
    expect(hour).toMatch(/^\d/)
    const time = await found()
    await p.clock.runFor(2 * MIN + 1000)
    await expect.poll(() => line(p), { timeout: 5000 }).toMatch(/^yesterday$/i)
    expect(await head(p)).toBe(`Yesterday at ${hour}`)
    if (!phone) expect(await found()).not.toBe(time)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour || engine !== 'chromium')('the device comes to another time zone while the page stands open', async () => {
  const p = await open(false, said.createdTimestamp + 5 * MIN)
  try {
    const there = 'Pacific/Kiritimati', hour = await head(p), told = (zone?: string) => new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone }).format(said.createdTimestamp)
    expect(told(there)).not.toBe(told())
    const devtools = await p.context().newCDPSession(p)
    await devtools.send('Emulation.setTimezoneOverride', { timezoneId: there })
    const inThatZone = await p.evaluate((t) => new Date(t).getHours(), said.createdTimestamp)
    await p.clock.runFor(31_000)
    await expect.poll(() => head(p), { timeout: 5000 }).not.toBe(hour)
    expect(Number((await head(p)).match(/(\d+):/)![1]) % 12).toBe(inThatZone % 12)
  } finally { await p.context().close() }
}, 60_000)
