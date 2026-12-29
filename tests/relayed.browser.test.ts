// What another agent writes into a thread is one quiet line there, as the steps are: who, and the first words. A press opens
// all of it, another folds it. Who it is from is a mention of that thread, and leads there; what leads nowhere has the same block in grey.
// FOLD_SHOTS=after takes pictures. FOLD_ENGINE=webkit: the iPhone's engine.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { atRest, engine, ready, startFold, still, type Fold, type Size } from './fold-kit.ts'
import { holdRow } from './hold-kit.ts'
import { pairedEvents } from './paired-events.ts'

const check = test.skipIf(!ready)
let f: Fold, shop: { id: string }, garden: { id: string }, last: Record<string, string> = {}
const over = (options: object) => ({ embeds: [{ footer: { text: `kimaki-send-v2:${JSON.stringify({ requestId: 'ab12', options })}` } }] })
const bot = (channelId: string, content: string, options: object = {}) => f.hub.twin.simulateUserMessage({ channelId, userId: f.hub.options.config.botUserId, content, ...options })
const him = (channelId: string, content: string) => f.hub.twin.simulateUserMessage({ channelId, userId: f.hub.options.config.ownerUserId, content })
const ASK = 'Garden to Checkout: which three plants sell best in winter? I need the names, the price of each and a picture that shows the whole plant.\n\n- one line for each\n- no more than **three**'
const MERGED = '-# » Merged 3 queued messages\n-# **CLI** 14:45: The pictures are cut to the new size.\n-# **CLI** 14:47: The price of the fern is 12.\n-# **CLI** 14:49: The page is up.\n-# Merged into one queued message'
/** Several as Kimaki takes them together: each with its minute and, from another computer, the thread it is from. */
const several = (...parts: Array<[string, string?, string?]>) => [`-# » Merged ${parts.length} queued messages`, ...parts.flatMap(([words, thread, who = 'CLI'], i) => [`-# **${who}** 14:4${i}: ${words}`, ...(thread ? [`-# from studio · thread ${thread} · session ses_example`] : [])])].join('\n')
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
/** The line's three parts: its arrow, the name of the thread it is from, its words. */
const arrow = (p: Page, id: string) => line(p, id).locator('svg').first()
const name = (p: Page, id: string) => line(p, id).locator('a, b').first()
const said = (p: Page, id: string) => line(p, id).locator('.what')
const unfolded = (p: Page, id: string) => row(p, id).locator('.relayed').count()
/** A finger or the mouse in the middle of a part. */
const press = async (l: Locator, touch: boolean) => {
  const p = l.page(), b = (await l.boundingBox())!, x = b.x + b.width / 2, y = b.y + b.height / 2
  await (touch ? p.touchscreen.tap(x, y) : p.mouse.click(x, y))
}
const SIZES = [['phone', 'phone'], ['tablet', { width: 1024, height: 1366 }], ['desktop', 'desktop']] as [string, Size][]

for (const [size, view] of SIZES) check(`${size}: other agents' messages are one quiet line each, and a press opens all of one`, async () => {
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
    await press(said(p, last.ask!), size !== 'desktop')
    await expect.poll(() => row(p, last.ask!).locator('.markdown li').count()).toBe(2)
    await still(p, `relayed-open-${size}`)
    // Open, its line is the name alone: the words stand under it, and a list close under what it belongs to.
    expect(await words(line(p, last.ask!))).toBe('Garden pages')
    expect(await name(p, last.ask!).locator('span').evaluate((b) => b.scrollWidth - b.clientWidth)).toBe(0)
    // Its arrow turns, the glyph in the name does not.
    await expect.poll(() => line(p, last.ask!).locator('svg').evaluateAll((all) => all.map((svg) => getComputedStyle(svg).transform))).toEqual(['matrix(0, 1, -1, 0, 0, 0)', 'none'])
    expect(await row(p, last.ask!).evaluate((el) => el.querySelector('.relayed ul')!.getBoundingClientRect().top - el.querySelector('.relayed .paragraph')!.getBoundingClientRect().bottom)).toBeLessThanOrEqual(12)
    // Its name is the one way to its thread.
    expect(await row(p, last.ask!).locator('a[href*="#/c/"]').count()).toBe(1)
    await press(arrow(p, last.ask!), size !== 'desktop')
    await expect.poll(() => row(p, last.ask!).locator('.markdown').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

for (const [size, view] of SIZES) check(`${size}: the name of a thread leads to it, and all the rest of its line unfolds it`, async () => {
  const p = await open(view), id = last.ask!, touch = size !== 'desktop', hash = () => p.evaluate(() => location.hash)
  try {
    await name(p, id).waitFor()
    // A finger has all of the row's height on the name, 24 (a phone's rows stand half points apart), and no more than its width.
    if (touch) {
      const reach = await line(p, id).evaluate((el) => {
        const a = el.querySelector('a')!.getBoundingClientRect(), b = el.getBoundingClientRect(), on = (x: number, y: number) => document.elementFromPoint(x, y)?.closest('a, button')
        const high = (x: number) => { let n = 0; for (let y = b.top - 10; y < b.bottom + 10; y += 0.25) if (el.contains(on(x, y) ?? null)) n += 0.25; return Math.round(n) }
        return { name: high(a.left + a.width / 2), words: high(a.right + 30), across: [a.left - 1.5, a.left + 1.5, a.right - 1.5, a.right + 1.5].map((x) => on(x, b.top + b.height / 2)?.tagName) }
      })
      expect(reach.across).toEqual(['BUTTON', 'A', 'A', 'BUTTON'])
      expect(reach.name).toBe(reach.words)
      expect(Math.abs(reach.words - 24)).toBeLessThanOrEqual(1)
    }
    for (const part of [said, arrow]) {
      await press(part(p, id), touch)
      await expect.poll(() => unfolded(p, id)).toBe(1)
      await press(arrow(p, id), touch)
      await expect.poll(() => unfolded(p, id)).toBe(0)
      expect(await hash()).toBe(`#/c/${shop.id}`)
    }
    // Folded, and open: he finds it again as he left it.
    for (const open of [0, 1]) {
      if (open) await press(arrow(p, id), touch)
      await expect.poll(() => unfolded(p, id)).toBe(open)
      const at = await name(p, id).boundingBox()
      await press(name(p, id), touch)
      await expect.poll(hash).toBe(`#/c/${garden.id}`)
      await line(p, id).waitFor({ state: 'detached' })
      await (size === 'phone' ? p.locator('.chat-header .menu').tap() : p.goBack())
      await expect.poll(hash).toBe(`#/c/${shop.id}`)
      await expect.poll(() => name(p, id).boundingBox()).toEqual(at)
      expect(await unfolded(p, id)).toBe(open)
    }
  } finally { await p.context().close() }
}, 60_000)

check('the keys reach both: the line, then the name on it', async () => {
  const p = await open('desktop'), id = last.ask!, focused = () => p.evaluate(() => { const e = document.activeElement!, b = e.getBoundingClientRect(); return { tag: e.tagName, line: e.closest('[id^="m-"]')?.id, wide: Math.round(b.width), ring: getComputedStyle(e).outlineStyle } })
  try {
    await line(p, id).waitFor()
    const wide = async (l: Locator) => Math.round((await l.boundingBox())!.width), of = { line: await wide(line(p, id)), name: await wide(name(p, id)) }
    await line(p, id).locator('button').focus()
    // The ring goes round the name, or round all of the line.
    await p.keyboard.press('Tab')
    expect(await focused()).toEqual({ tag: 'A', line: `m-${id}`, wide: of.name, ring: 'solid' })
    await p.keyboard.press('Shift+Tab')
    expect(await focused()).toEqual({ tag: 'BUTTON', line: `m-${id}`, wide: of.line, ring: 'solid' })
    expect(await p.getByRole('button', { name: /^Garden pages Which three plants/, expanded: false }).count()).toBe(1)
    await p.keyboard.press('Enter')
    await expect.poll(() => unfolded(p, id)).toBe(1)
    expect(await p.getByRole('button', { name: 'Garden pages', exact: true, expanded: true }).count()).toBe(1)
    await p.keyboard.press('Space')
    await expect.poll(() => unfolded(p, id)).toBe(0)
    await p.keyboard.press('Tab')
    await p.keyboard.press('Enter')
    await expect.poll(() => p.evaluate(() => location.hash)).toBe(`#/c/${garden.id}`)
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
        await line(p, live).locator('button').focus()
        await p.keyboard.press('Enter')
        await expect.poll(() => row(p, live).locator('.relayed').count()).toBe(1)
        await p.keyboard.press('Enter')
        await expect.poll(() => row(p, live).locator('.relayed').count()).toBe(0)
      } else {
        // A hold is the message's: its menu, and nothing opens.
        await holdRow(row(p, live))
        await p.locator('.sheet-item').first().waitFor()
        expect(await unfolded(p, live)).toBe(0)
      }
    } finally { await p.context().close() }
  }
}, 90_000)

check('the thread a line is from stands in the pill of a mentioned one, as high as a line of steps, never over half of the chat and whole beside a short word, and does what that does', async () => {
  const long = await f.demo.website.threads.create({ name: 'The pictures of every plant in the shop, large and small' }), room = await f.demo.website.threads.create({ name: 'Labels' })
  for (let i = 0; i < 3; i++) await bot(room.id, `-# ┣ read _labels/${i}.md_`)
  const id = (await bot(room.id, 'All of them are in the folder now, each in two sizes.', { ...over({ sourceThreadId: long.id }), extra: { writer: { machine: 'studio', thread: long.id } } })).id
  const short = (await bot(room.id, 'Yes.', { ...over({ sourceThreadId: garden.id }), extra: { writer: { machine: 'studio', thread: garden.id } } })).id
  await bot(room.id, `They are in <#${long.id}>.`)
  for (const size of ['phone', 'desktop'] as const) {
    const p = await f.page(size, {}, size === 'phone' ? { touch: true, ios: true } : {}), chip = p.locator('.markdown .channel-chip')
    try {
      await f.go(p, `#/c/${room.id}`)
      await chip.waitFor()
      const look = (l: Locator) => l.evaluate((e) => { const s = getComputedStyle(e); return [s.color, s.backgroundColor, s.textDecorationLine, s.cursor] })
      const at = await p.evaluate((id) => {
        const el = document.querySelector(`#m-${id} .steps`)!, pill = el.querySelector('a, b')!, own = document.querySelector('.message > .steps')!
        return { line: el.getBoundingClientRect(), own: own.getBoundingClientRect().height, pill: pill.getBoundingClientRect().width, cut: pill.lastElementChild!.scrollWidth > pill.lastElementChild!.clientWidth }
      }, id)
      expect(at.line.height).toBe(at.own)
      expect(at.pill).toBeLessThanOrEqual((await p.locator('.chat').boundingBox())!.width / 2)
      expect(await name(p, short).locator('span').evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(false)
      if (size === 'phone') expect(at.cut).toBe(true)
      expect(await look(name(p, id))).toEqual(await look(chip))
      expect(await look(name(p, id))).not.toEqual(await look(p.locator('.message > .steps b').first()))
      const sheet = p.locator('.sheet'), items = () => sheet.locator('.sheet-item, .menu-item').allInnerTexts()
      const menu = async (l: Locator) => {
        await (size === 'phone' ? holdRow(l) : l.click({ button: 'right' }))
        await sheet.getByText('Copy link').waitFor()
        const all = await items()
        await p.keyboard.press('Escape')
        await sheet.waitFor({ state: 'detached' })
        return all
      }
      // Held, or pressed with the other button: the link's own menu, not the message's, and nothing unfolds.
      expect(await menu(name(p, id))).toEqual(await menu(chip.locator('.chip-lead').first()))
      expect(await unfolded(p, id)).toBe(0)
      if (size === 'phone') continue
      await chip.hover()
      await p.waitForTimeout(300)
      const lit = await look(chip)
      await name(p, id).hover()
      await p.waitForTimeout(300)
      expect(await look(name(p, id))).toEqual(lit)
      expect(await look(chip)).not.toEqual(lit)
      // The middle button: a tab of its own, at that moment, and this one stays.
      const address = await name(p, id).getAttribute('href')
      expect(address).toMatch(new RegExp(`^#/c/${long.id}/\\d{17,20}$`))
      const [tab] = await Promise.all([p.context().waitForEvent('page'), name(p, id).click({ button: 'middle' })])
      expect(tab.url() === 'about:blank' ? address : new URL(tab.url()).hash).toBe(address)
      await tab.close()
      expect(await p.evaluate(() => location.hash)).toBe(`#/c/${room.id}`)
    } finally { await p.context().close() }
  }
}, 90_000)

check('what leads nowhere is not blue: several messages of several agents, one that nobody knows, a computer; and several of one thread name it', async () => {
  const room = await f.demo.website.threads.create({ name: 'Prices' }), seeds = await f.demo.website.threads.create({ name: 'Seed list' })
  await bot(room.id, '-# ┣ read _prices.md_')
  await bot(room.id, 'I read the prices.')
  const sent = async (content: string, more: object = {}) => (await bot(room.id, content, more)).id
  const plain = {
    'Another agent': await sent('-# » **CLI:** Nobody knows from where.'),
    Studio: await sent('It is all in the shed.', { ...over({}), extra: { writer: { machine: 'studio' } } }),
    '3 messages': await sent(MERGED),
    '2 messages': await sent(several(['The fern is out.', garden.id], ['Holly is in.', seeds.id])),
    // Gone, or not for him: a thread he has no name of.
    'Another agent, of a thread he does not know': await sent('-# » **CLI:** From far away.\n-# from studio · thread 1500000000000000001'),
  }
  await him(room.id, 'Water it.')
  const one = await sent(several(['Garden: the fern is out.', garden.id], ['Holly is in.', garden.id])), some = await sent(several(['The moss is dry.', garden.id], ['Water it.', undefined, 'Sam'], ['It is wet.', seeds.id]))
  const p = await open('desktop')
  try {
    await f.go(p, `#/c/${room.id}`)
    await line(p, some).waitFor()
    const look = (l: Locator) => l.evaluate((e) => { const s = getComputedStyle(e); return { color: s.color, ground: s.backgroundColor, weight: s.fontWeight, size: s.fontSize } })
    // The block of a thread's name: its size, its corners, its place, and no colour that says it can be pressed.
    const block = (l: Locator) => l.evaluate((e) => { const s = getComputedStyle(e), b = e.getBoundingClientRect(), of = e.parentElement!.getBoundingClientRect(); return [s.paddingLeft, s.paddingRight, s.borderRadius, s.fontSize, s.fontWeight, b.height, b.left - of.left, b.top - of.top] })
    const grey = await p.evaluate(() => { const e = document.createElement('i'); e.style.cssText = 'color: var(--text-muted); background: rgb(var(--tint-rgb) / 0.06)'; document.body.append(e); const s = getComputedStyle(e), v = { color: s.color, ground: s.backgroundColor, weight: '500', size: '12px' }; e.remove(); return v })
    const own = p.locator('.message > .steps'), steps = await look(own.locator('b')), high = (await own.boundingBox())!.height, icon = await line(p, one).locator('a svg').innerHTML()
    for (const [who, id] of Object.entries(plain)) {
      expect(await words(name(p, id)), who).toBe(who.split(',')[0])
      expect(await line(p, id).locator('a').count(), who).toBe(0)
      expect(await look(name(p, id)), who).toEqual(grey)
      expect(await block(name(p, id)), who).toEqual(await block(name(p, one)))
      expect((await line(p, id).boundingBox())!.height, who).toBe(high)
      expect(await name(p, id).locator('svg').innerHTML(), who).toBe(icon)
      // All of the line is one press.
      await press(name(p, id), false)
      await expect.poll(() => unfolded(p, id), { message: who }).toBe(1)
      await press(name(p, id), false)
      await expect.poll(() => unfolded(p, id), { message: who }).toBe(0)
    }
    // Of one thread: its name, then how many. The name is not said again in the words.
    expect(await words(line(p, one))).toBe('Garden pages 2 messages The fern is out. Holly is in.')
    expect(await look(line(p, one).locator('b'))).toEqual(steps)
    expect((await line(p, one).boundingBox())!.height).toBe(high)
    // Open, each begins with its own thread, or with the grey block. A person's words stand in the chat as his: they are not here again.
    const all = [one, some, plain['2 messages'], plain['3 messages'], plain['Another agent']]
    for (const id of all) await press(arrow(p, id), false)
    const parts = (id: string) => row(p, id).locator('.relayed > *').evaluateAll((all) => all.map((e) => [e.textContent, e.querySelector('a')?.getAttribute('href')?.split('/')[2]]))
    await expect.poll(() => parts(one)).toEqual([['Merged 2 queued messages', undefined], ['Garden pages 14:40: Garden: the fern is out.', garden.id], ['Garden pages 14:41: Holly is in.', garden.id]])
    expect(await words(line(p, one))).toBe('Garden pages 2 messages')
    expect(await parts(plain['2 messages'])).toEqual([['Merged 2 queued messages', undefined], ['Garden pages 14:40: The fern is out.', garden.id], ['Seed list 14:41: Holly is in.', seeds.id]])
    expect(await words(line(p, some))).toBe('2 messages')
    expect(await parts(some)).toEqual([['Garden pages 14:40: The moss is dry.', garden.id], ['Seed list 14:42: It is wet.', seeds.id]])
    expect((await parts(plain['3 messages'])).map(([text]) => text)).toEqual(['Merged 3 queued messages', 'Another agent 14:45: The pictures are cut to the new size.', 'Another agent 14:47: The price of the fern is 12.', expect.stringMatching(/^Another agent 14:49: The page is up\.\s*Merged into one queued message$/)])
    expect(await look(row(p, plain['3 messages']).locator('.relayed-part b').first())).toEqual(grey)
    // Several are as quiet as one by itself: their lines are not taken for a table of names and what they are.
    const ink = (id: string) => row(p, id).locator('.relayed').evaluate((el) => [...new Set([...el.querySelectorAll('*')].filter((e) => !e.closest('a') && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())).map((e) => getComputedStyle(e).color))])
    const quiet = await ink(plain['Another agent'])
    expect(quiet).toHaveLength(1)
    for (const id of all) expect(await ink(id)).toEqual(quiet)
    // The name stands in the first line of its words.
    const { a, first } = await row(p, one).locator('.relayed').evaluate((el) => { const part = el.children[1]!, words = document.createRange(); words.selectNodeContents(part.querySelector('.paragraph')!); return { a: part.querySelector('a')!.getBoundingClientRect(), first: words.getClientRects()[0]! } })
    expect(Math.abs((a.top + a.bottom) / 2 - (first.top + first.bottom) / 2)).toBeLessThanOrEqual(1)
    expect(first.left - a.right).toBeGreaterThan(3)
  } finally { await p.context().close() }
}, 90_000)

check('a name that comes late stands in its place and leads to its thread, and no line moves', async () => {
  const room = await f.demo.website.threads.create({ name: 'Tools' })
  await bot(room.id, 'I look for the spade.')
  // The thread is started from this message later: its id is the message's.
  const shed = await f.demo.website.send('The shed is built.'), id = (await bot(room.id, `-# » **CLI:** The spade is in the shed.\n-# from studio · thread ${shed.id}`)).id
  const many = (await bot(room.id, several(['The rake is new.', shed.id], ['The hose leaks.', garden.id]))).id, after = (await bot(room.id, 'Then I dig.')).id
  const p = await f.page('desktop')
  if (engine === 'webkit') await pairedEvents(f, p)
  try {
    await f.go(p, `#/c/${room.id}`)
    await row(p, after).waitFor()
    await press(arrow(p, many), false)
    await expect.poll(() => unfolded(p, many)).toBe(1)
    await atRest(p, '.chat-history')
    const tops = () => p.locator('.chat-history [id^="m-"]').evaluateAll((all) => all.map((e) => [e.id, e.getBoundingClientRect().top, e.getBoundingClientRect().height])), before = await tops()
    expect(await words(line(p, id))).toBe('Another agent The spade is in the shed.')
    expect(await words(row(p, many).locator('.relayed-part').first())).toBe('Another agent 14:40: The rake is new.')
    await shed.startThread({ name: 'Garden shed' })
    await expect.poll(() => words(line(p, id))).toBe('Garden shed The spade is in the shed.')
    expect(await words(row(p, many).locator('.relayed-part').first())).toBe('Garden shed 14:40: The rake is new.')
    expect(await tops()).toEqual(before)
    await press(name(p, id), false)
    await expect.poll(() => p.evaluate(() => location.hash)).toBe(`#/c/${shed.id}`)
  } finally { await p.context().close() }
}, 60_000)

check('a long one folds again from its middle', async () => {
  const room = await f.demo.website.threads.create({ name: 'Plants' }), id = (await bot(room.id, Array.from({ length: 90 }, (_, i) => `Plant ${i} of ninety.`).join('\n'), { ...over({ sourceThreadId: garden.id }), extra: { writer: { machine: 'studio', thread: garden.id } } })).id
  const p = await f.page('desktop'), list = p.locator('.chat-history'), less = p.getByRole('button', { name: 'Show less of this message' })
  try {
    await f.go(p, `#/c/${room.id}`)
    await line(p, id).waitFor()
    await press(said(p, id), false)
    await expect.poll(() => unfolded(p, id)).toBe(1)
    await atRest(p, '.chat-history')
    await list.evaluate((el) => { el.scrollTop = el.scrollHeight / 2 })
    await less.click()
    await expect.poll(() => unfolded(p, id)).toBe(0)
    await less.waitFor({ state: 'detached' })
    expect(await line(p, id).locator('button').evaluate((b) => b === document.activeElement)).toBe(true)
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

// Each kind of block an agent writes, in one message.
const KINDS = `**Garden pages: two beds are ready.**

## Care
**Tools:** the spade, which lies in the shed.
**Water:** every evening; **not** at noon.
**Light:** half a day is enough for them.

## What is left
- **Fern:** one more pot.
- ivy

| Plant | Pots | Where |
|---|---|---|
| Fern | 12 | by the wall |
| Ivy | 3 | **the gate** |

> as you said
✅ **Beds**: dug
⚠️ the gate is open

1. Sow.
2. Wait.`
check('opened, all of its words stand in the quiet colour of the line, whatever they are written in', async () => {
  const room = await f.demo.website.threads.create({ name: 'Beds' })
  await him(room.id, 'How far are the beds?')
  const { id } = await bot(room.id, KINDS, { ...over({ sourceThreadId: garden.id }), extra: { writer: { machine: 'studio', thread: garden.id } } })
  for (const theme of ['vocorum', 'light'] as const) {
    const p = await f.page('phone', { theme }, { touch: true, ios: true, scale: 2 })
    try {
      await f.go(p, `#/c/${room.id}`)
      await line(p, id).click()
      await row(p, id).locator('.relayed table').waitFor()
      await still(p, `relayed-kinds-${theme}`)
      expect(await row(p, id).locator('.relayed .kv dt').count()).toBe(3)
      const others = await row(p, id).locator('.relayed').evaluate((el) => {
        const own = getComputedStyle(el).color
        return [...el.querySelectorAll('.markdown *')].filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()) && !e.closest('code, a, .mention') && getComputedStyle(e).color !== own)
          .map((e) => `${e.tagName.toLowerCase()}.${e.className}: ${e.textContent}`)
      })
      expect(others).toEqual([])
    } finally { await p.context().close() }
  }
}, 60_000)

check('opened, a table wider than the chat scrolls in its own place and the words around it keep to the chat', async () => {
  const room = await f.demo.website.threads.create({ name: 'Measures' })
  await him(room.id, 'How large are the beds?')
  const head = ['Bed', 'Length on the north side', 'Length on the south side', 'Depth of the soil', 'Pots along the edge', 'Watered in the morning', 'Watered in the evening', 'Last turned over']
  const table = [head, head.map(() => '---'), ...[1, 2].map((n) => head.map((_, i) => (i ? `${n * i * 100} centimetres` : `Bed ${n}`)))].map((r) => `| ${r.join(' | ')} |`).join('\n')
  const { id } = await bot(room.id, `Both beds were measured this morning, and the longer one is the one beside the wall where the ivy grew until last summer.\n\n${table}`, { ...over({ sourceThreadId: garden.id }), extra: { writer: { machine: 'studio', thread: garden.id } } })
  for (const size of ['phone', { width: 1440, height: 900 }] as Size[]) {
    const p = await f.page(size, {}, size === 'phone' ? { touch: true, ios: true } : {})
    try {
      await f.go(p, `#/c/${room.id}`)
      await line(p, id).click()
      await row(p, id).locator('.relayed table').waitFor()
      const past = () => row(p, id).evaluate((el) => {
        const end = el.getBoundingClientRect().right
        return [...el.querySelectorAll('.relayed .markdown, .relayed .paragraph, .relayed .md-table-wrap')].map((e) => Math.max(0, Math.round(e.getBoundingClientRect().right - end)))
      })
      await expect.poll(past).toEqual([0, 0, 0])
    } finally { await p.context().close() }
  }
}, 60_000)

check('opened, two pictures side by side stay in the chat, and a small table is as wide as its words', async () => {
  const room = await f.demo.website.threads.create({ name: 'Pictures' })
  await him(room.id, 'How do the beds look?')
  const attachments = [1, 2].map((n) => ({ id: `${900 + n}`, filename: `bed-${n}.png`, size: 999, url: `${f.origin}/attachments/${900 + n}/bed-${n}.png`, proxy_url: `${f.origin}/attachments/${900 + n}/bed-${n}.png`, content_type: 'image/png', width: 590, height: 1280 }))
  const { id } = await bot(room.id, 'Both beds from the gate.\n\n| Bed | Pots |\n|---|---|\n| One | 3 |', { attachments, ...over({ sourceThreadId: garden.id }), extra: { writer: { machine: 'studio', thread: garden.id } } })
  for (const size of ['phone', { width: 1440, height: 900 }] as Size[]) {
    const p = await f.page(size, {}, size === 'phone' ? { touch: true, ios: true } : {})
    try {
      await f.go(p, `#/c/${room.id}`)
      await line(p, id).click()
      await row(p, id).locator('.relayed .media-cell').nth(1).waitFor()
      const boxes = await row(p, id).evaluate((el) => {
        const end = el.getBoundingClientRect().right
        return { past: [...el.querySelectorAll('.relayed .mosaic, .relayed .media-cell')].map((e) => Math.max(0, Math.round(e.getBoundingClientRect().right - end))), table: el.querySelector('.relayed table')!.getBoundingClientRect().width }
      })
      expect(boxes.past).toEqual([0, 0, 0])
      expect(boxes.table).toBeLessThan(200)
    } finally { await p.context().close() }
  }
}, 60_000)
