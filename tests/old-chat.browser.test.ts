// A chat from the spring: one message of each form an older Kimaki wrote and Discord brought along (src/old-lines.ts), drawn
// as today's are. What is stored stays as it was.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, chat = '', bot = '', me = '', reads = ''
const snowflake = (ms: number) => ((BigInt(ms) - 1420070400000n) << 22n).toString()
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const thread = await f.demo.kimaki.threads.create({ name: 'Garden page' }), now = await thread.send('Still here.')
  chat = thread.id; bot = now.author.id; me = f.hub.options.config.ownerUserId
  let at = Date.parse('2026-02-03T09:10:00Z')
  const said = (authorId: string, content: string, more: object = {}) => { at += 60_000; return { id: snowflake(at), channelId: chat, authorId, timestamp: new Date(at), content, ...more } }
  const file = (id: string, filename: string, type: string, more: object = {}) => ({ id, filename, url: '', size: 812_000, content_type: type, missing: true, ...more })
  const rows = [
    said(me, 'Make the picture on the garden page larger'), said(bot, '⬥ I read the page first.'), said(bot, '┣ thinking'), said(bot, '┣ bash _List the files_'), said(bot, '◼︎ edit *src/page.ts* (+12-3)'), said(bot, '⨯ bash _Run the tests_'),
    said(bot, '⬦ context usage 30%'), said(bot, '-# ⬦ prompt cache miss'), said(bot, '⬥ Done, it is **480** wide now.', { pinned: true }), said(bot, `*GardenSite ⋅ main ⋅ 2m 30s ⋅ 31% ⋅ claude-opus-4-6* <@${me}>`),
    said(me, '', { flags: 8192, attachments: JSON.stringify([file('91', 'voice-message.ogg', 'audio/ogg', { duration_secs: 12, waveform: 'AAAA' })]) }),
    said(bot, '🎤 Transcribing voice message...'), said(bot, '📝 **Transcribed message:** And put the date under it'), said(bot, '_Completed in 1m 4s ⋅ 20% ⋅ ses_4fk29xQ0a ⋅ claude-opus-4-5 ⋅ **plan**_'),
    said(me, 'And this one?', { attachments: JSON.stringify([file('92', 'IMG_0311.png', 'image/png', { width: 900, height: 1200 })]) }),
    said(bot, '» **sam:** and the picture below\nit is small too'), said(bot, '» **kimaki-cli:** Read the night check and do what it says'), said(bot, `> *GardenSite ⋅ 1m ⋅ 3% ⋅ gpt-5.5* <@${me}>`),
    said(me, 'And the last?', { type: 19, messageReference: JSON.stringify({ type: 0, channel_id: chat, message_id: '1400000000000000001' }) }), said(bot, 'Bigger pictures', { type: 4 }),
  ]
  reads = rows[8]!.id
  await f.hub.twin.prisma.message.createMany({ data: rows })
}, 90_000)
afterAll(() => f?.stop())

test.skipIf(!behaviour)('a chat from the spring reads as one from today: no marks of then, small notes, no run end that calls him', async () => {
  for (const [size, look] of [['phone', { ios: true, touch: true }], ['desktop', {}]] as const) {
    const p = await f.page(size, {}, look)
    try {
      await p.setViewportSize(size === 'phone' ? { width: 440, height: 2000 } : { width: 1300, height: 1700 })
      await f.go(p, `#/c/${chat}`)
      await p.locator(`#m-${reads}`).waitFor()
      if (process.env['SHOTS']) { await p.waitForTimeout(900); await p.screenshot({ path: `${process.env['SHOTS']}/after-${size}.png` }) }
      const words = await p.locator('.messages').first().innerText()
      expect(words).not.toMatch(/[⬥⬦]|Transcrib|Completed in|ses_4fk/)
      for (const said of ['I read the page first.', 'And put the date under it', '4 steps', 'IMG_0311.png', 'no longer available', 'Original message unavailable']) expect(words, said).toContain(said)
      expect(await p.locator('.message.mentioned').count()).toBe(0)
      const height = (text: string) => p.getByText(text, { exact: false }).last().evaluate((e) => parseFloat(getComputedStyle(e).fontSize))
      const [answer, note, miss, asked] = await Promise.all(['Done, it is', 'context usage 30%', 'prompt cache miss', 'and the picture below'].map(height))
      expect([note! < answer!, miss, asked! < answer!]).toEqual([true, note, true])
    } finally { await p.context().close() }
  }
  expect((await f.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: reads } })).content).toBe('⬥ Done, it is **480** wide now.')
}, 90_000)

test.skipIf(!behaviour)('an old message is found, pinned and changed in today’s form too', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${chat}`)
    const row = p.locator(`#m-${reads}`)
    await row.waitFor()
    // A change of it that comes while the chat is open brings the old form no second time.
    await f.hub.twin.prisma.message.update({ where: { id: reads }, data: { content: '⬥ Done, it is **520** wide now.' } })
    await f.hub.events.messageChanged(reads)
    await expect.poll(() => row.innerText()).toContain('520')
    expect(await row.innerText()).not.toContain('⬥')
    const [pins, found] = await p.evaluate(async (id) => Promise.all([`/client/channels/${id}/pins`, `/client/search?q=wide`].map(async (at) => (await fetch(at)).text())), chat)
    for (const answer of [pins, found]) { expect(answer).toContain('Done, it is'); expect(answer).not.toContain('⬥') }
  } finally { await p.context().close() }
}, 60_000)
