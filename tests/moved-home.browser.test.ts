// His servers came from Discord, and one of them became the hub's home in place of the empty server it had made. Every page of his
// that stood open said "Another account is signed in here now" at the next thing he did, and what he had written before was gone.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startEmptyFold } from './fold-kit.ts'

let f: Awaited<ReturnType<typeof startEmptyFold>>
beforeAll(async () => { if (behaviour) f = await startEmptyFold() }, 90_000)
afterAll(() => f?.stop())

test.skipIf(!behaviour)('a hub that got another home takes what an open page sends, and keeps what was written in it', async () => {
  const { config } = f.hub.options, { prisma } = f.hub.twin
  const shop = await f.hub.store.addGuild('Shop')
  await f.hub.reload()
  const of = (guildId: string) => prisma.channel.findFirstOrThrow({ where: { guildId, name: 'general', type: 0 } })
  const home = await of(config.guildId), general = await of(shop.id)
  const p = await f.page('desktop'), box = p.locator('.composer textarea')
  try {
    await f.go(p, `#/c/${general.id}`)
    await box.fill('Half a thought')
    await f.go(p, `#/c/${home.id}`)
    await box.waitFor()
    config.guildId = shop.id
    // Still open, and told of nothing.
    await box.fill('Said after it')
    await box.press('Enter')
    await expect.poll(() => prisma.message.count({ where: { channelId: home.id, content: 'Said after it' } })).toBe(1)
    await p.waitForTimeout(500)
    expect(await p.getByText('Another account is signed in').count()).toBe(0)
    // Opened anew it knows the new home, and it is still his page.
    await p.waitForTimeout(500)
    await f.go(p, `#/c/${general.id}`)
    await p.reload()
    await expect.poll(() => box.inputValue()).toBe('Half a thought')
    await box.press('Enter')
    await expect.poll(() => prisma.message.count({ where: { channelId: general.id, content: 'Half a thought' } })).toBe(1)
    // A hub of before the change asks for its home of now in the name: the word comes, and Reload is the way on.
    const refused = new Set<string>()
    await p.route('**/client/**', (r) => {
      const input = r.request().headers()['x-vocorum-input']
      if (!input || input === `${config.botUserId}.${shop.id}:${config.ownerUserId}`) return r.fallback()
      refused.add(input)
      return r.fulfill({ status: 409, json: { error: 'Another account is signed in here now.', reason: 'other-account' } })
    })
    await box.fill('To an older hub')
    await box.press('Enter')
    const reload = p.getByRole('button', { name: 'Reload' })
    await reload.waitFor()
    await Promise.all([p.waitForEvent('load'), reload.click()])
    refused.clear()
    await box.fill('Once more')
    await box.press('Enter')
    await expect.poll(() => prisma.message.count({ where: { channelId: general.id, content: 'Once more' } })).toBe(1)
    expect([...refused]).toEqual([])
    // A page that belongs to somebody else is refused as before.
    const bot = config.botUserId
    for (const [input, status] of [[`${bot}.${home.guildId}:1`, 409], [`1.${shop.id}:${config.ownerUserId}`, 409], [bot, 409]] as const) {
      expect(await p.evaluate((input) => fetch('/client/typing', { method: 'POST', headers: { 'x-vocorum-input': input } }).then((r) => r.status), input), input).toBe(status)
    }
  } finally { await p.context().close() }
}, 60_000)
