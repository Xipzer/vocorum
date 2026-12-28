// An agent that asks with buttons alone, no words of its own: the lists and the alerts say what it said above them, as the
// card in Agents does, and with nothing said the answers it offers (they said nothing, and Notifications ended its
// sentence on a colon with an empty quote). And a chat's long name in Unreads ends in "…"
// with its number beside it: it was cut in the middle of a letter, and the number was pushed out of the card.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const button = (id: string, label: string) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(ButtonStyle.Success)
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.demo.thread.send({ content: 'Both are ready.\n-# *kimaki ⋅ main ⋅ 2s ⋅ 12% ⋅ claude-opus-5-5*' })
  await f.demo.thread.send({ content: '', components: [new ActionRowBuilder<ButtonBuilder>().addComponents(button('a', 'Restart both'), button('b', 'Restart one'), button('c', 'Not now'))] })
  await f.hub.events.flush()
  await vi.waitFor(() => expect(f.hub.sessions.summaryOf(f.demo.thread.id)?.ask?.choices?.length).toBe(3), 10_000)
}, 90_000)
afterAll(async () => { if (f) await f.stop() })
const SAID = 'Both are ready.', ASKS = 'Restart both, Restart one or Not now'

test.skipIf(!behaviour)('an alert sent later says the same as one sent at once', async () => {
  const { ask } = f.hub.sessions.summaryOf(f.demo.thread.id)!
  expect(ask).toMatchObject({ text: '', before: SAID })
  expect(await f.hub.sessions.question(f.demo.thread.id, ask!.messageId)).toBe(SAID)
})

test.skipIf(!behaviour)('desktop: For you says what was said above the buttons; a long name in Unreads keeps its number', async () => {
  const p = await f.page('desktop', {})
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.user-panel .inbox-button').click()
    expect(await p.locator('.inbox-panel .need-card .ov-line').first().innerText()).toBe(SAID)
    const long = await (await f.demo.website.send('Start')).startThread({ name: 'Boats and timetables. Take over the remaining rows from the older notebook and finish them' })
    for (let i = 0; i < 3; i++) await long.send(`Line ${i}`)
    await p.getByRole('tab', { name: /^Unreads/ }).click()
    const head = p.locator('.unread-chat', { hasText: 'Boats and timetables' }).locator('.cm-group-head')
    await head.waitFor()
    const seen = await head.evaluate((el) => {
      const name = el.querySelector<HTMLElement>('.inbox-title')!, words = el.querySelector<HTMLElement>('.inbox-name') ?? name
      const count = el.querySelector('.count-badge')?.getBoundingClientRect(), room = el.querySelector('.cm-where')!.getBoundingClientRect()
      return { dots: getComputedStyle(words).textOverflow, cut: words.scrollWidth > words.clientWidth, count: !!count && count.width > 0 && count.right <= room.right + 0.5 }
    })
    expect(seen).toEqual({ dots: 'ellipsis', cut: true, count: true })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: the notification quotes what was said above the buttons, and with nothing said the answers offered', async () => {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel .inbox-button').tap()
    const row = p.locator('.notif', { hasText: 'is waiting for you in' })
    await row.waitFor()
    expect((await row.locator('.notif-quote').innerText()).trim()).toBe(SAID)
    const bare = await f.demo.kimaki.threads.create({ name: 'Nothing said' }) as ThreadChannel
    await bare.send({ content: '', components: [new ActionRowBuilder<ButtonBuilder>().addComponents(button('d', 'Restart both'), button('e', 'Restart one'), button('f', 'Not now'))] })
    await expect.poll(async () => (await row.filter({ hasText: 'Nothing said' }).locator('.notif-quote').innerText()).trim()).toBe(ASKS)
  } finally { await p.context().close() }
}, 60_000)
