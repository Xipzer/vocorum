// A thread that a command made has its card under the command's answer ("Created new thread #hi"): no message of the chat
// began it, so nothing else would show it there. A thread that a message began keeps its one card, on that message, and a
// thread that was there before is only named.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const { guild } = f.demo.kimaki
  const kept = [...(await guild.commands.fetch()).values()].map((c) => ({ name: c.name, description: c.description, options: c.options as never }))
  await guild.commands.set([...kept, { name: 'begin', description: 'Begin', options: [{ name: 'how', description: 'How', type: 3 }] }])
  f.demo.bot.removeAllListeners('interactionCreate')
  f.demo.bot.on('interactionCreate', async (i) => {
    if (!i.isChatInputCommand() || i.commandName !== 'begin') return
    const how = i.options.getString('how')
    await i.deferReply()
    const started = how === 'message' ? await f.demo.kimaki.send('Look at the release notes') : undefined
    const thread = how === 'named' ? f.demo.thread : await f.demo.kimaki.threads.create({ name: `By ${how}`, ...(started && { startMessage: started.id }) })
    await i.editReply({ content: `-# Created new thread <#${thread.id}>` })
  })
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

for (const screen of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${screen}: the card of a thread a command made hangs under its answer, once`, async () => {
  const phone = screen === 'phone', p = await f.page(phone ? { width: 440, height: 956 } : { width: 1440, height: 900 }, { theme: 'dark' }, { touch: phone, ios: phone })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const answers = p.locator('.chat-history .message', { hasText: 'Created new thread' })
  for (const [how, own, all] of [['command', 1, 1], ['message', 0, 1], ['named', 0, null]] as const) {
    const before = await answers.count()
    expect(await p.evaluate(async ([id, how]) => (await fetch('/client/commands', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ channelId: id, name: 'begin', options: [{ name: 'how', type: 3, value: how }] }) })).status, [f.demo.kimaki.id, how])).toBe(200)
    await expect.poll(() => answers.count(), { timeout: 15_000 }).toBe(before + 1)
    const cards = answers.last().locator('.thread-card')
    await expect.poll(() => cards.count()).toBe(own)
    await p.waitForTimeout(400)
    expect(await cards.count(), how).toBe(own)
    if (all !== null) expect(await p.locator('.chat-history .message').filter({ has: p.locator('.thread-card', { hasText: `By ${how}` }) }).count(), how).toBeGreaterThanOrEqual(all)
    if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/card-${screen}-${engine}-${how}.png` })
    if (own) {
      const [words, card] = await Promise.all([answers.last().locator('.message-body').evaluate((el) => el.getBoundingClientRect().left), cards.evaluate((el) => el.getBoundingClientRect().left)])
      expect(Math.abs(words - card)).toBeLessThan(2)
      // The line into the card comes from under the avatar, as on a message that began a thread.
      const line = (row: Locator) => row.evaluate((el) => el.querySelector('.thread-spine')!.getBoundingClientRect().top - el.querySelector('.message-head .author-avatar .avatar')!.getBoundingClientRect().bottom)
      const [here, there] = [await line(answers.last()), await line(p.locator('.chat-history .message', { hasText: 'Fix the footer that goes missing' }).first())]
      expect(Math.abs(here - there), `${here} and ${there}`).toBeLessThan(1.5)
    }
  }
  await p.context().close()
}, 90_000)
