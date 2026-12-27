// Agents rename their threads all day. A message that says a thread's name says the new one at once, also where it knew
// none before, and it alone is drawn again; a name that no message on the page says draws none.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold, type Size } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const post = (body: object) => f.demo.bot.rest.post(`/channels/${f.demo.website.id}/messages`, { body }) as Promise<{ id: string }>
const log = (p: Page) => p.evaluate(() => {
  const { draws, totals } = (window as unknown as { perfLog: () => { draws: Record<string, number>; totals: Record<string, { n: number }> } }).perfLog()
  return { messages: draws['message'] ?? 0, renames: totals['THREAD_UPDATE']?.n ?? 0, told: Object.values(totals).reduce((sum, t) => sum + t.n, 0) }
})
/** Nothing told and no message drawn for a while: what the opening or a change brought is over. */
async function quiet(p: Page) {
  for (let was = await log(p); ; ) {
    await p.waitForTimeout(500)
    const now = await log(p)
    if (now.told === was.told && now.messages === was.messages) return now
    was = now
  }
}

for (const size of ['desktop', 'phone'] satisfies Size[]) {
  test.skipIf(!behaviour)(`${size}: a renamed thread has its new name in every message that says it, and one nobody mentions draws none again`, async () => {
    const p = await f.page(size)
    try {
      const { kimaki } = f.demo
      const said = await kimaki.threads.create({ name: 'Harbour survey' }), linked = await kimaki.threads.create({ name: 'Tide tables' })
      const from = await kimaki.threads.create({ name: 'Boat list' }), other = await kimaki.threads.create({ name: 'Print the postcards' })
      const original = await from.send('Twelve boats are in')
      for (let i = 0; i < 6; i++) await post({ content: `Line ${i} of the morning round, **all well**` })
      await post({ content: `Read <#${said.id}> next, then https://discord.com/channels/${kimaki.guildId}/${linked.id}` })
      await post({ message_reference: { type: 1, channel_id: from.id, message_id: original.id } })
      await f.go(p, `#/c/${f.demo.website.id}`)
      const chips = p.locator('.messages .channel-chip'), source = p.locator('.messages .link-button', { hasText: '#' })
      await expect.poll(() => chips.allInnerTexts()).toEqual(expect.arrayContaining(['Harbour survey', 'Tide tables']))
      await expect.poll(() => source.last().innerText()).toBe('#Boat list')

      const before = await quiet(p)
      expect(before.messages).toBeGreaterThan(6)
      for (const [i, name] of ['Postcards printed', 'Postcards sent'].entries()) {
        await other.setName(name)
        await expect.poll(async () => (await log(p)).renames).toBeGreaterThan(before.renames + i)
      }
      expect((await quiet(p)).messages - before.messages).toBe(0)

      // Twice each: after the first change the page has asked for its names anew.
      for (const round of ['one', 'two']) {
        const was = (await quiet(p)).messages
        await said.setName(`Harbour ${round}`)
        await expect.poll(() => chips.allInnerTexts()).toContain(`Harbour ${round}`)
        // The first change of a message calls it once more, for what its own effects set as it came (they reset what is unset).
        const drawn = (await quiet(p)).messages - was
        expect(drawn, 'the message that says it').toBeGreaterThan(0)
        expect(drawn, 'only the message that says it').toBeLessThanOrEqual(round === 'one' ? 2 : 1)
        await linked.setName(`Tides ${round}`)
        await expect.poll(() => chips.allInnerTexts()).toContain(`Tides ${round}`)
        await from.setName(`Boats ${round}`)
        await expect.poll(() => source.last().innerText()).toBe(`#Boats ${round}`)
      }
      expect(await chips.allInnerTexts()).toEqual(expect.arrayContaining(['Harbour two', 'Tides two']))
    } finally { await p.context().close() }
  }, 90_000)
}

test.skipIf(!behaviour)('a mention of a thread the page does not know yet gets its name once the thread is there, and loses it with the thread', async () => {
  const p = await f.page('desktop')
  try {
    // A thread started from a message has that message's id.
    const start = await f.demo.kimaki.send('Count the lamps on the quay')
    await post({ content: `The lamps are counted in <#${start.id}>` })
    await f.go(p, `#/c/${f.demo.website.id}`)
    const line = async () => (await p.locator('.messages .message .markdown', { hasText: 'The lamps are counted in' }).innerText()).trim()
    await expect.poll(line).toBe('The lamps are counted in #unknown')
    await quiet(p)
    const thread = await start.startThread({ name: 'Quay lamps' })
    await expect.poll(line).toBe('The lamps are counted in Quay lamps')
    await thread.setName('Forty lamps')
    await expect.poll(line).toBe('The lamps are counted in Forty lamps')
    await thread.delete()
    await expect.poll(line).toBe('The lamps are counted in #unknown')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('an open menu to choose a chat from has a new thread, a new name, and not one that is gone', async () => {
  const p = await f.page('desktop')
  try {
    const kept = await f.demo.kimaki.threads.create({ name: 'Rope store' })
    await post({ content: 'Where to?', components: [{ type: 1, components: [{ type: 8, custom_id: 'where', placeholder: 'Pick a chat' }] }] })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.select-trigger', { hasText: 'Pick a chat' }).click()
    const names = () => p.locator('.choice-options [role="option"] .sheet-item-text > span:first-child').allInnerTexts()
    await expect.poll(names).toEqual(expect.arrayContaining(['Rope store', '#website']))
    await kept.setName('Rope and sail store')
    await expect.poll(names).toContain('Rope and sail store')
    const made = await f.demo.kimaki.threads.create({ name: 'Net loft' })
    await expect.poll(names).toContain('Net loft')
    await made.delete()
    await expect.poll(names).not.toContain('Net loft')
    expect(await names()).toEqual(expect.arrayContaining(['Rope and sail store', '#website']))
  } finally { await p.context().close() }
}, 60_000)
