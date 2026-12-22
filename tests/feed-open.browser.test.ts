// A thread that only reports, as his treasury: locked, begun from a message in its channel, with more new than a
// screen holds. It opens at its newest, says once that nobody writes there, and draws no empty row for the note that
// points at the message it began with. The same thread as a chat keeps the place he read to and the lock's banner.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, log: ThreadChannel, last = '', note = '', readTo = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const starter = await f.demo.kimaki.send('Every new coin is said here, once.')
  log = await starter.startThread({ name: 'Coin watch' })
  // Discord's own note, which came over with every thread begun from a message.
  note = String(BigInt(log.id) + 1n)
  await f.hub.twin.prisma.message.create({ data: { id: note, channelId: log.id, authorId: starter.author.id, timestamp: starter.createdAt, content: '', type: 21, messageReference: JSON.stringify({ type: 0, channel_id: starter.channelId, message_id: starter.id, guild_id: starter.guildId }) } as never })
  const sent: string[] = []
  // No two alike: nothing folds.
  for (let i = 0; i < 24; i++) sent.push((await log.send(`${'Ant Bee Cat Dog Elk Fox Gnu Hen Ibis Jay Kite Lynx Mole Newt Owl Pug Quail Rook Seal Toad Urial Vole Wren Yak'.split(' ')[i]} was listed\nby hand\nand looked at`)).id)
  last = sent.at(-1)!
  await log.setLocked(true)
  readTo = sent[3]!
}, 120_000)
afterAll(async () => { await f?.stop() })

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: a feed opens at its newest and says once that it only reports`, async () => {
  const meta = async (output: boolean) => expect((await fetch(`${f.hub.localUrl}/hub/threads/${log.id}/meta`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ output }) })).status).toBe(200)
  for (const feed of [false, true]) {
    await meta(feed)
    await f.hub.store.setRead(f.owner, [[log.id, readTo]])
    const p = await f.page(size, {}, size === 'phone' ? { touch: true, ios: true } : {})
    try {
      const chat = p.locator('.app > .chat')
      await f.go(p, `#/c/${log.id}`)
      await chat.locator('.new-divider').waitFor({ state: 'attached' })
      await p.waitForTimeout(800)
      if (process.env['SHOTS']) await p.screenshot({ path: `${process.env['SHOTS']}/${size}-${feed}.png` })
      const seen = await p.locator(`#m-${last}`).evaluate((el) => el.getBoundingClientRect().bottom <= el.closest('.chat-history')!.getBoundingClientRect().bottom + 1)
      expect([feed, seen]).toEqual([feed, feed])
      // What is new is one press away.
      if (feed) expect(await chat.locator('.new-bar').innerText()).toMatch(/new messages/)
      expect(await chat.locator('.locked-banner').count()).toBe(feed ? 0 : 1)
      expect(await chat.locator('.output-bar').count()).toBe(feed ? 1 : 0)
      await chat.locator('.chat-history').evaluate((el) => { el.scrollTop = 0 })
      await chat.getByText('Every new coin is said here, once.').first().waitFor()
      expect(await p.locator(`#m-${note}`).count()).toBe(0)
    } finally { await p.context().close() }
  }
}, 90_000)
