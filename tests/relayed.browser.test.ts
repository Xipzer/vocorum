// What another agent writes into a thread is one quiet line there, as the steps are: who, and the first words. A press opens
// all of it, another folds it. FOLD_SHOTS=after takes pictures. FOLD_ENGINE=webkit: the iPhone's engine.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, ready, startFold, still, type Fold, type Size } from './fold-kit.ts'
import { holdRow } from './hold-kit.ts'
import { pairedEvents } from './paired-events.ts'

const check = test.skipIf(!ready)
let f: Fold, shop: { id: string }, garden: { id: string }, last: Record<string, string> = {}
const over = (options: object) => ({ embeds: [{ footer: { text: `kimaki-send-v2:${JSON.stringify({ requestId: 'ab12', options })}` } }] })
const bot = (channelId: string, content: string, options: object = {}) => f.hub.twin.simulateUserMessage({ channelId, userId: f.hub.options.config.botUserId, content, ...options })
const him = (channelId: string, content: string) => f.hub.twin.simulateUserMessage({ channelId, userId: f.hub.options.config.ownerUserId, content })
const ASK = 'Garden to Checkout: which three plants sell best in winter? I need the names, the price of each and a picture that shows the whole plant.\n\n- one line for each\n- no more than **three**'
const MERGED = '-# » Merged 3 queued messages\n-# **CLI** 14:45: The pictures are cut to the new size.\n-# **CLI** 14:47: The price of the fern is 12.\n-# **CLI** 14:49: The page is up.\n-# Merged into one queued message'
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  garden = await f.demo.website.threads.create({ name: 'Garden pages' })
  shop = await f.demo.website.threads.create({ name: 'Checkout page' })
  await him(shop.id, 'Can the checkout say which plants go well together?')
  await bot(shop.id, 'Yes. I ask the garden pages which ones sell best, and put them under the basket.')
  last.ask = (await bot(shop.id, ASK, { ...over({ sourceThreadId: garden.id }), extra: { writer: { machine: 'studio', thread: garden.id } } })).id
  last.answer = (await bot(shop.id, `**Garden pages** answers "Which three plants sell best?":\n\nFern, ivy and holly. The pictures are in the shop's folder.`, { ...over({ answers: { id: 'q1', thread: garden.id, state: 'answered' } }), extra: { writer: { machine: 'studio', thread: garden.id } } })).id
  last.echo = (await bot(shop.id, `-# » **CLI:** Two of the pictures are too wide for a phone, so I cut them.\n-# from studio · thread ${garden.id}`)).id
  last.merged = (await bot(shop.id, MERGED)).id
  last.done = (await bot(shop.id, 'The three plants stand under the basket now, with their prices.')).id
}, 120_000)
afterAll(async () => { await f?.stop() })

const open = async (size: Size) => {
  const p = await f.page(size, { theme: process.env['FOLD_LIGHT'] ? 'light' : 'vocorum' }, size === 'desktop' ? {} : { touch: true, ios: true, scale: 2 })
  await f.go(p, `#/c/${shop.id}`)
  await p.locator(`#m-${last.done}`).waitFor()
  return p
}
const row = (p: Page, id: string) => p.locator(`#m-${id}`)
const line = (p: Page, id: string) => row(p, id).locator('.message-body > .steps')
const words = async (l: Locator) => (await l.innerText()).replace(/\s+/g, ' ').trim()

for (const [size, view] of [['phone', 'phone'], ['tablet', { width: 1024, height: 1366 }], ['desktop', 'desktop']] as [string, Size][]) check(`${size}: other agents' messages are one quiet line each, and a press opens all of one`, async () => {
  const p = await open(view)
  try {
    await line(p, last.merged!).waitFor()
    await still(p, `relayed-${size}`)
    expect(await words(line(p, last.ask!))).toMatch(/^Garden pages Which three plants sell best in winter\?/)
    expect(await words(line(p, last.answer!))).toMatch(/^Garden pages Fern, ivy and holly\./)
    expect(await words(line(p, last.echo!))).toMatch(/^Garden pages Two of the pictures/)
    expect(await words(line(p, last.merged!))).toBe('3 messages The pictures are cut to the new size. The price of the fern is 12. The page is up.')
    for (const id of [last.ask!, last.answer!, last.echo!, last.merged!]) {
      expect((await line(p, id).boundingBox())!.height).toBeLessThanOrEqual(20)
      expect(await row(p, id).locator('.message-head, .markdown').count()).toBe(0)
    }
    // Clear, and nothing in the way of a finger's press.
    await line(p, last.ask!).click()
    await expect.poll(() => row(p, last.ask!).locator('.markdown li').count()).toBe(2)
    await still(p, `relayed-open-${size}`)
    // Open, its line is the name alone: the words stand under it, and a list close under what it belongs to.
    expect(await words(line(p, last.ask!))).toBe('Garden pages')
    expect(await line(p, last.ask!).locator('.agent-name > span').evaluate((b) => b.scrollWidth - b.clientWidth)).toBe(0)
    // Its arrow turns, the thread's glyph in the name does not.
    await expect.poll(() => line(p, last.ask!).locator('svg').evaluateAll((all) => all.map((svg) => getComputedStyle(svg).transform))).toEqual(['matrix(0, 1, -1, 0, 0, 0)', 'none'])
    expect(await row(p, last.ask!).evaluate((el) => el.querySelector('.relayed ul')!.getBoundingClientRect().top - el.querySelector('.relayed .paragraph')!.getBoundingClientRect().bottom)).toBeLessThanOrEqual(12)
    await row(p, last.ask!).locator('.writer-thread').waitFor()
    await line(p, last.ask!).click()
    await expect.poll(() => row(p, last.ask!).locator('.markdown').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

check('what is no agent\'s, or calls him, stands whole; and each way an agent\'s words come in is a line that says who', async () => {
  const room = await f.demo.website.threads.create({ name: 'Stock list' }), owner = f.hub.options.config.ownerUserId
  const from = (options: object, thread: string | undefined = garden.id) => ({ ...over(options), extra: { writer: { machine: 'studio', ...(thread && { thread }) } } })
  const sent = async (content: string, more: object = {}) => (await bot(room.id, content, more)).id
  const whole = {
    his: (await him(room.id, 'CLI: my own words, and\nmore of them.')).id,
    calls: await sent(`<@${owner}> which of the two pictures?`, from({ sourceThreadId: garden.id })),
    named: await sent('-# » **Sam:** Is the fern in stock?'),
    routine: await sent('-# » **routine #3:** Count the plants.'),
    own: await sent('I count them now.'),
  }
  const lines: Array<[string, string]> = [
    [await sent('Shop to Stock (the third time): is the fern in stock?', from({ sourceThreadId: garden.id })), 'Garden pages Is the fern in stock?'],
    [await sent('Pages: the fern is out.', from({ sourceThreadId: garden.id })), 'Garden pages The fern is out.'],
    [await sent('**Garden pages to Stock, the fern:** it is out.', from({ sourceThreadId: garden.id })), 'Garden pages The fern: it is out.'],
    [await sent('- Garden, one thing more: water them.', from({ sourceThreadId: garden.id })), 'Garden pages One thing more: water them.'],
    // A label that is not who writes to whom is one of its words.
    [await sent('Urgent: water them.', from({ sourceThreadId: garden.id })), 'Garden pages Urgent: water them.'],
    [await sent('I want to know, before noon, what is in stock.', from({ sourceThreadId: garden.id })), 'Garden pages I want to know, before noon, what is in stock.'],
    [await sent('No thread is named here.', from({}, '')), 'Studio No thread is named here.'],
    [await sent('-# » **CLI:** Nobody knows from where.'), 'Another agent Nobody knows from where.'],
    [await sent('-# » **CLI (Discord):** This one neither.'), 'Another agent This one neither.'],
    [await sent('**Garden pages** did not answer "Is it done?": its run was cut off by a restart.', from({ answers: { id: 'q2', thread: garden.id, state: 'failed' } })), 'Garden pages did not answer "Is it done?": its run was cut off by a restart.'],
    [await sent('A friend\'s agent asks something. Answer with your final message.\n\n> How long does the fern live?', from({ question: 'q3', asker: { name: 'Robin\'s laptop' } }, '')), 'Robin\'s laptop How long does the fern live?'],
  ]
  for (const size of ['phone', 'desktop'] as const) {
    const p = await f.page(size, {}, size === 'phone' ? { touch: true, ios: true } : {})
    if (engine === 'webkit') await pairedEvents(f, p)
    try {
      await f.go(p, `#/c/${room.id}`)
      await line(p, lines.at(-1)![0]).waitFor()
      for (const [id, says] of lines) expect(await words(line(p, id))).toBe(says)
      for (const id of Object.values(whole)) expect(await line(p, id).count(), id).toBe(0)
      // One that comes while he looks is a line at once, and what the chat's agent says after it goes on under its name.
      const live = await sent(`-# » **CLI:** One more (${size}).`), after = await sent(`Done (${size}).`)
      await row(p, after).waitFor()
      expect(await words(line(p, live))).toBe(`Another agent One more (${size}).`)
      expect(await row(p, after).locator('.message-head').count()).toBe(0)
      if (size === 'desktop') {
        await line(p, live).focus()
        await p.keyboard.press('Enter')
        await expect.poll(() => row(p, live).locator('.relayed').count()).toBe(1)
        await p.keyboard.press('Enter')
        await expect.poll(() => row(p, live).locator('.relayed').count()).toBe(0)
      } else {
        // A hold is the message's: its menu, and nothing opens.
        await holdRow(row(p, live))
        await p.locator('.sheet-item').first().waitFor()
        expect(await line(p, live).getAttribute('aria-expanded')).toBe('false')
      }
    } finally { await p.context().close() }
  }
}, 90_000)

check('who another agent\'s line is from stands in the pill of a mentioned thread, as high as a line of steps and never over half of it', async () => {
  const long = await f.demo.website.threads.create({ name: 'The pictures of every plant in the shop, large and small' }), room = await f.demo.website.threads.create({ name: 'Labels' })
  for (let i = 0; i < 3; i++) await bot(room.id, `-# ┣ read _labels/${i}.md_`)
  const said = (await bot(room.id, 'All of them are in the folder now, each in two sizes.', { ...over({ sourceThreadId: long.id }), extra: { writer: { machine: 'studio', thread: long.id } } })).id
  await bot(room.id, `They are in <#${long.id}>.`)
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${room.id}`)
    await p.locator('.markdown .channel-chip').waitFor()
    const at = await p.evaluate((id) => {
      const el = document.querySelector(`#m-${id} .steps`)!, pill = el.querySelector('.agent-name')!, own = document.querySelector('.message > .steps')!, look = (e: Element) => { const s = getComputedStyle(e); return [s.color, s.backgroundColor] }
      return { line: el.getBoundingClientRect(), own: own.getBoundingClientRect().height, pill: pill.getBoundingClientRect().width, cut: pill.lastElementChild!.scrollWidth > pill.lastElementChild!.clientWidth, look: look(pill), mention: look(document.querySelector('.markdown .channel-chip')!), steps: look(own.querySelector('b')!) }
    }, said)
    expect(at.line.height).toBe(at.own)
    expect(at.pill).toBeLessThanOrEqual(at.line.width / 2 + 1)
    expect(at.cut).toBe(true)
    expect(at.look).toEqual(at.mention)
    expect(at.look).not.toEqual(at.steps)
  } finally { await p.context().close() }
}, 60_000)

check('a channel\'s own posts stand whole, whoever wrote them', async () => {
  const { id } = await bot(f.demo.website.id, 'The spring list is out.', { ...over({ sourceThreadId: garden.id }), extra: { writer: { machine: 'studio', thread: garden.id } } })
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await row(p, id).locator('.message-head').waitFor()
    expect(await line(p, id).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
