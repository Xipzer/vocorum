// What a press, an answer or something that loads changes in a chat leaves everything in its place or moves it in one
// glide, wherever in the chat it is (tests/leaps-kit.ts): only what changed in the last message glided, the rest leapt.
import type { Page } from 'playwright-core'
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type Interaction, type Message, type MessageReaction, type ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { inTurn } from './helpers.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const SIZES = { computer: { width: 1440, height: 900 }, iPad: { width: 1032, height: 1376 }, phone: { width: 390, height: 844 } }
const relay = ['-# » **Harbour office:** The soundings are in, sheet by sheet.', ...Array.from({ length: 9 }, (_, i) => `-# Mark ${i + 1}: the lead touched sand at ${i + 3} fathoms.`)].join('\n')
const tide = (i: number) => `Entry ${i} of the harbour log.\n\nThe tide stood at mark ${i} and the wind had gone round to the west.`

async function scene(size: keyof typeof SIZES, name: string) {
  const thread = await f.demo.kimaki.threads.create({ name: `Leaps ${name} ${size}` }) as ThreadChannel
  for (let i = 0; i < 30; i++) await thread.send(tide(i))
  const at: Record<string, Message> = {}
  at['spoiler'] = await thread.send('The depth is ||eleven fathoms, and the ground is sand and shell||, says the lead.')
  at['relay'] = await thread.send(relay)
  at['job'] = await thread.send('✗ **Chart printing** · failed after 4m 2s: The press ran out of ink on sheet nine.')
  at['middle'] = await thread.send(tide(20))
  for (let i = 21; i < 23; i++) await thread.send(tide(i))
  if (name === 'further up') for (let i = 40; i < 60; i++) await thread.send(tide(i))
  const p = await f.page(SIZES[size], {}, { touch: size !== 'computer', ios: size !== 'computer' })
  await f.go(p, `#/c/${thread.id}`)
  await p.locator('.chat-history .message').last().waitFor()
  const own = await p.evaluate((id) => fetch(`/client/channels/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'Sound it again at the pier, please.' }) }).then((r) => r.json()).then((m) => m.id as string), thread.id)
  await thread.send(tide(30))
  at['last'] = await thread.send(tide(31))
  await p.locator(`#m-${at['last'].id}`).waitFor()
  await p.waitForTimeout(1500)
  const row = (id: string) => p.locator(`#m-${id}`)
  const menu = async (id: string, item: string) => {
    await row(id).locator('.markdown').first().click({ button: 'right' })
    await p.getByRole('menuitem', { name: item, exact: true }).click()
  }
  return { p, thread, at, own, row, menu }
}
const seen: string[] = []
const step = async (p: Page, what: string, run: () => Promise<unknown>, near?: string) => {
  // Its row is in the view before the press, or the press itself would scroll there.
  if (near) await p.evaluate((id) => { const r = document.getElementById(`m-${id}`)!, el = r.closest('.chat-history')!, a = r.getBoundingClientRect(), b = el.getBoundingClientRect(); if (a.top < b.top + 60 || a.bottom > b.bottom - 60) { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true })); el.scrollTop += a.top - b.top - el.clientHeight / 2 } }, near)
  await p.waitForTimeout(900)
  await watchLeaps(p, '.app > .chat .chat-history > div > *, .app > .chat > .chat-foot, .app > .chat > .chat-header', true)
  await run()
  await p.waitForTimeout(700)
  const { found, frames } = await leaps(p)
  expect(frames, what).toBeGreaterThan(10)
  for (const l of found) seen.push(`${what}: ${l.x} ${l.y} px, ${l.count}, ${l.what}`)
}

// Two of the six in a round before a release: each walks thirty changes at their own pace.
const CASES = (Object.keys(SIZES) as Array<keyof typeof SIZES>).flatMap((size) => (['at the end', 'further up'] as const).map((place) => ({ size, place })))
for (const { size, place } of inTurn(CASES, 2)) test.skipIf(!behaviour)(`what changes in a chat leaves all in its place or moves it once, ${size}, ${place}`, async () => {
  const s = await scene(size, place), { p, thread, at, own, row, menu } = s
  let on!: MessageReaction
  try {
    if (place === 'further up') {
      await p.locator('.chat-history').evaluate((el, id) => { const r = document.getElementById(`m-${id}`)!; el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true })); el.scrollTop += r.getBoundingClientRect().top - el.getBoundingClientRect().top - el.clientHeight / 2 }, at['middle']!.id)
      await p.waitForTimeout(900)
    }
    await step(p, 'another reacts to a message in the middle', async () => { on = await at['middle']!.react('👍') })
    await step(p, 'and takes it off', () => on.users.remove())
    await step(p, 'another reacts to the last', async () => { on = await at['last']!.react('👍') })
    await step(p, 'and takes it off', () => on.users.remove())
    await step(p, 'a second and a third reaction beside the first', async () => { for (const e of ['👍', '✅', '👀']) { await at['middle']!.react(e); await p.waitForTimeout(500) } })
    await step(p, 'the first of three goes', () => at['middle']!.reactions.resolve('👍')!.users.remove())
    await step(p, 'spoiler', () => row(at['spoiler']!.id).locator('.spoiler').first().click(), at['spoiler']!.id)
    await step(p, 'show all', () => row(at['relay']!.id).locator('.relay-toggle').first().click(), at['relay']!.id)
    await step(p, 'show less', () => row(at['relay']!.id).locator('.relay-toggle').first().click(), at['relay']!.id)
    await step(p, 'job opens', () => row(at['job']!.id).locator('.job-outcome summary').first().click(), at['job']!.id)
    await step(p, 'job closes', () => row(at['job']!.id).locator('.job-outcome summary').first().click(), at['job']!.id)
    await step(p, 'edit', () => menu(own, 'Edit Message'), own)
    await step(p, 'cancel', () => p.keyboard.press('Escape'))
    await step(p, 'reply', () => menu(at['middle']!.id, 'Reply'), at['middle']!.id)
    await step(p, 'reply closed', () => p.locator('.reply-bar button').last().click())
    await step(p, 'select', () => menu(at['middle']!.id, 'Select Messages'), at['middle']!.id)
    await step(p, 'select done', () => p.locator('.selection-dock .pick-cancel').click())
    if (place === 'at the end') {
      await p.route('**/pictures.example/**', async (r) => { await new Promise((d) => setTimeout(d, 700)); await r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="240"><rect width="360" height="240" fill="teal"/></svg>' }) })
      await step(p, 'a file of text comes', () => thread.send({ files: [{ attachment: Buffer.from(Array.from({ length: 24 }, (_, i) => `mark ${i}`).join('\n')), name: 'marks.txt' }] }))
      await step(p, 'a short one', () => thread.send({ files: [{ attachment: Buffer.from('one mark'), name: 'mark.txt' }] }))
      await step(p, 'a card with a picture of no known size', async () => { await thread.send({ embeds: [{ title: 'Deploy finished', image: { url: 'https://pictures.example/a.svg' }, footer: { text: 'ci' } }] }); await p.waitForTimeout(1500) })
    }
    if (size === 'computer') {
      await step(p, 'bookmark', () => menu(at['middle']!.id, 'Bookmark Message'), at['middle']!.id)
      await row(at['middle']!.id).locator('.markdown').first().hover()
      await step(p, 'bookmark off', () => row(at['middle']!.id).getByRole('button', { name: 'Remove bookmark' }).click())
    }
    if (place === 'at the end') {
      const last = await thread.send('✗ **Sheet folding** · failed after 1m 9s: The folder jammed on sheet two.')
      await row(last.id).waitFor()
      for (const what of ['the last job opens', 'the last job closes']) await step(p, what, () => row(last.id).locator('.job-outcome summary').first().click())
    }
    await step(p, 'the New line comes', () => menu(at['relay']!.id, 'Mark Unread'), at['relay']!.id)
    await step(p, 'the New line goes to another message', () => menu(at['spoiler']!.id, 'Mark Unread'), at['spoiler']!.id)
    expect(seen.join('\n')).toBe('')
  } finally { seen.length = 0; await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('a card unfolded at the end of a chat that nearly fills the pane: the rows make room in one move', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'A short log' }) as ThreadChannel
  for (let i = 0; i < 6; i++) await thread.send(tide(i))
  const last = await thread.send('✗ **Sheet folding** · failed after 1m 9s: The folder jammed on sheet two.')
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${thread.id}`)
    await p.locator(`#m-${last.id}`).waitFor()
    // As tall as what is in it, and a little more.
    const free = await p.locator('.chat-history').evaluate((el) => el.clientHeight - (el.firstElementChild as HTMLElement).offsetHeight)
    await p.setViewportSize({ width: 1280, height: p.viewportSize()!.height - free + 40 })
    await p.waitForTimeout(1500)
    for (const what of ['opens', 'closes']) await step(p, what, () => p.locator(`#m-${last.id} .job-outcome summary`).click())
    expect(seen.join('\n')).toBe('')
  } finally { seen.length = 0; await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a press is answered, and the answer grows as it comes in: the chat goes on from where it is', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'An answer that grows' }) as ThreadChannel
  for (let i = 0; i < 30; i++) await thread.send(tide(i))
  const asked = await thread.send({ content: 'Shall the chart go out?', components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId('chart-out').setLabel('Send it').setStyle(ButtonStyle.Primary))] })
  const answers = async (i: Interaction) => {
    if (!i.isButton() || i.customId !== 'chart-out') return
    await i.reply('Which harbour?')
    await new Promise((done) => setTimeout(done, 120))
    await i.editReply({ content: 'Which harbour?', embeds: [{ title: 'Harbours', description: 'North pier\nSouth pier\nThe old lock' }] })
  }
  // The demo's agent answers every button itself.
  const others = thread.client.listeners('interactionCreate') as Array<(i: Interaction) => void>
  thread.client.removeAllListeners('interactionCreate').on('interactionCreate', answers)
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${thread.id}`)
    await p.locator(`#m-${asked.id}`).waitFor()
    await p.waitForTimeout(1500)
    await p.evaluate((id) => {
      const w = window as unknown as { tops: Array<[number, number]> }, row = document.getElementById(`m-${id}`)!, frame = new MessageChannel()
      w.tops = []
      frame.port1.onmessage = () => { w.tops.push([row.getBoundingClientRect().top, performance.now()]); requestAnimationFrame(() => frame.port2.postMessage(0)) }
      frame.port2.postMessage(0)
    }, asked.id)
    await p.locator(`#m-${asked.id}`).getByRole('button', { name: 'Send it' }).click()
    await p.getByText('The old lock').waitFor()
    await p.waitForTimeout(700)
    const tops = await p.evaluate(() => (window as unknown as { tops: Array<[number, number]> }).tops)
    // A busy machine draws few frames, and one step then holds the way of several: each is measured by its own time.
    const steps = tops.slice(1).map(([y, at], i) => (tops[i]![0] - y) / Math.max(1, (at - tops[i]![1]) / 34))
    const way = tops[0]![0] - tops.at(-1)![0]
    expect(way).toBeGreaterThan(100)
    expect(Math.max(...steps), JSON.stringify(steps.filter((s) => s).map(Math.round))).toBeLessThan(way / 3)
  } finally {
    thread.client.off('interactionCreate', answers)
    for (const other of others) thread.client.on('interactionCreate', other)
    await p.context().close()
  }
}, 60_000)
