// What a press, an answer or something that loads changes in a chat leaves everything in its place or moves it in one
// glide, wherever in the chat it is (tests/leaps-kit.ts): only what changed in the last message glided, the rest leapt.
import type { Locator, Page } from 'playwright-core'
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
  const { found, frames } = await leaps(p, 11)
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
      for (const what of ['the last job opens', 'the last job closes']) await step(p, what, () => row(last.id).locator('.job-outcome summary').first().click(), last.id)
    }
    await step(p, 'the New line comes', () => menu(at['relay']!.id, 'Mark Unread'), at['relay']!.id)
    await step(p, 'the New line goes to another message', () => menu(at['spoiler']!.id, 'Mark Unread'), at['spoiler']!.id)
    expect(seen.join('\n')).toBe('')
  } finally { seen.length = 0; await p.context().close() }
}, 120_000)

// Picking messages is a state of the chat he is in: every message was made anew for it, and again as it was over. The list was
// nearly empty for a moment and stood at its first message then, what he had unfolded was shut, what played had stopped.
const WAYS = [
  ...(['computer', 'iPad', 'phone'] as const).flatMap((size) => (['at the end', 'in the middle'] as const).flatMap((place) => (['a message', 'the header'] as const).map((from) => ({ size, place, from, split: false })))),
  ...(['at the end', 'in the middle'] as const).map((place) => ({ size: 'computer' as const, place, from: 'a message' as const, split: true })),
]
for (const { size, place, from, split } of inTurn(WAYS, 4)) test.skipIf(!behaviour)(`picking messages, and done with it, the chat is the same and stands where it stood: ${size}, ${place}, from ${from}${split ? ', beside another chat' : ''}`, async () => {
  const touch = size !== 'computer', atEnd = place === 'at the end'
  const name = `Picks ${place} ${from} ${size}`, card = split ? await f.demo.kimaki.send('Who has the soundings?') : undefined
  const thread = await (card ? card.startThread({ name }) : f.demo.kimaki.threads.create({ name })) as ThreadChannel
  // On a touch screen a short one is as tall as a finger needs it only while he picks.
  const log = async (n: number) => { for (let i = 0; i < n; i++) await thread.send(i % 3 ? `Sounding ${i}: sand.` : tide(i)) }
  await log(36)
  const long = await thread.send(relay)
  await log(atEnd ? 3 : 30)
  const p = await f.page(SIZES[size], {}, { touch, ios: touch })
  try {
    await f.go(p, `#/c/${split ? f.demo.kimaki.id : thread.id}`)
    if (card) await p.locator(`#m-${card.id} .thread-card`).click()
    const chat = split ? '.chat.split' : '.app > .chat'
    const pane = p.locator(`${chat} .chat-history`), row = p.locator(`${chat} #m-${long.id}`), dock = p.getByRole('region', { name: 'Message selection' })
    const press = (at: Locator) => (touch ? at.tap() : at.click())
    const scroll = (by: number | 'to it') => row.evaluate((el, by) => {
      const list = el.closest('.chat-history')!
      list.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }))
      list.scrollTop += by === 'to it' ? el.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientHeight / 2 : by
    }, by).then(() => p.waitForTimeout(900))
    await row.waitFor({ state: 'attached' })
    await p.waitForTimeout(1500)
    if (!atEnd) await scroll('to it')
    await press(row.locator('.relay-toggle').first())
    await p.waitForTimeout(700)
    await pane.evaluate((el) => { (window as unknown as { was: Element[] }).was = [...el.querySelectorAll('.message')] })
    // Every message in view, and where it stands; which of those there were are gone, and whether what he unfolded is open.
    const stands = () => pane.evaluate((el) => {
      const view = el.getBoundingClientRect(), rows = [...el.querySelectorAll('.message')].map((m) => ({ id: m.id, box: m.getBoundingClientRect() }))
      return {
        rows: rows.filter(({ box }) => box.bottom > view.top && box.top < view.bottom).map(({ id, box }) => ({ id, y: Math.round(box.top), whole: box.top >= view.top })),
        gone: (window as unknown as { was: Element[] }).was.filter((m) => !m.isConnected).map((m) => m.id),
        open: el.querySelector('.relay-toggle')?.getAttribute('aria-expanded') === 'true',
        end: el.scrollHeight - el.clientHeight - el.scrollTop <= 1,
      }
    })
    const does = async (what: string, run: () => Promise<unknown>, shown: boolean, gone: string[] = []) => {
      await watchLeaps(p, `${chat} .chat-history > div > *, ${chat} > .chat-foot, ${chat} > .chat-header`, true)
      await run()
      await dock.waitFor({ state: shown ? 'visible' : 'detached' })
      await p.waitForTimeout(700)
      expect((await leaps(p)).found, what).toEqual([])
      const now = await stands()
      expect({ gone: now.gone, open: now.open }, what).toEqual({ gone, open: !gone.length })
      return now
    }
    const picks = () => does('picks', async () => {
      if (from === 'a message') {
        await row.locator('.markdown').first().click({ button: 'right' })
        return press(p.getByRole('menuitem', { name: 'Select Messages', exact: true }))
      }
      await press(touch ? p.locator(`${chat} > .chat-header .chat-title`) : p.locator(`${chat} > .chat-header`).getByRole('button', { name: 'More', exact: true }))
      if (touch) await press(p.getByRole('button', { name: 'More options' }))
      await press(p.getByText('Select Messages', { exact: true }))
    }, true)
    const done = () => does('done', () => press(dock.getByRole('button', { name: 'Cancel' })), false)
    // The message he pressed for it, or else the one at the line the list keeps (reading-place.ts).
    const read = ({ rows }: Awaited<ReturnType<typeof stands>>) => (from === 'a message' && rows.find(({ id }) => id === `m-${long.id}`)) || (touch ? rows.at(-1)! : rows.find(({ whole }) => whole)!)
    const before = await stands()
    const picking = await picks()
    if (atEnd && from === 'the header') expect(picking.end).toBe(true)
    else expect(picking.rows).toContainEqual(read(before))
    expect(await done()).toEqual(before)
    // He goes on reading while he picks.
    await picks()
    await scroll(-150)
    const reads = await stands()
    expect((await done()).rows).toContainEqual(read(reads))
    // He is left where he reads, or followed again once he is back.
    if (atEnd) await scroll(10_000)
    const next = await thread.send('The lead is stowed.')
    await p.locator(`${chat} #m-${next.id}`).waitFor({ state: 'attached' })
    await p.waitForTimeout(700)
    expect((await stands()).end).toBe(atEnd)
    // What he deletes leaves the rest where it was, but for its own room and what a finger needed of the next.
    if (!atEnd) await scroll('to it')
    const kept = await stands()
    await picks()
    const box = p.locator(`${chat} button[data-pick-id="${long.id}"]`)
    if (from === 'the header') await press(box)
    const room = (await box.boundingBox())!.height, under = kept.rows[kept.rows.findIndex(({ id }) => id === `m-${long.id}`) + 1]!
    const now = await does('deletes', async () => {
      await press(dock.getByRole('button', { name: 'Delete' }))
      await press(p.getByRole('alertdialog').getByRole('button', { name: touch ? 'Yes' : 'Delete', exact: true }))
    }, false, [`m-${long.id}`])
    expect(now.end).toBe(atEnd)
    expect(Math.abs(now.rows.find(({ id }) => id === under.id)!.y - under.y)).toBeLessThanOrEqual(room + 44)
  } finally { await p.context().close() }
}, 90_000)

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

// What stands in a message was known only once the chat had been still for a moment: words that came sooner sent the file's foot down at once.
test.skipIf(!behaviour)('the words of a file come while its message is still on its way in: it opens to them in one move', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Words that come late' }) as ThreadChannel
  for (let i = 0; i < 20; i++) await thread.send(tide(i))
  const last = await thread.send(tide(20)), p = await f.page(SIZES.iPad, {}, { touch: true, ios: true })
  try {
    let asked = () => {}, go = () => {}
    await p.route('**/attachments/**', async (r) => { await new Promise<void>((done) => { go = done; asked() }); await r.continue().catch(() => {}) })
    await f.go(p, `#/c/${thread.id}`)
    await p.locator(`#m-${last.id}`).waitFor()
    // By itself, and as a message above it is on its way too.
    for (const [name, face] of [['one', ''], ['two', ''], ['three', '👍'], ['four', '🎉']] as const) {
      await p.waitForTimeout(900)
      const words = new Promise<void>((done) => { asked = done })
      await watchLeaps(p, '.app > .chat .chat-history > div > *, .app > .chat > .chat-foot', true)
      const [{ id }] = await Promise.all([thread.send({ files: [{ attachment: Buffer.from('one mark'), name: `${name}.txt` }] }), face && last.react(face)])
      await words
      await p.locator(`#m-${id} .text-file`).waitFor()
      go()
      await p.waitForTimeout(900)
      const { found } = await leaps(p, 11)
      expect(found.map((l) => `${l.y} px, ${l.what}`), name).toEqual([])
    }
  } finally { await p.context().close() }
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
