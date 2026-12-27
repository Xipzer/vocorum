// Several messages that waited and went to the agent as one are written out once more by its bot. What stands in the chat already
// is not drawn again: no line that repeats it, also as it comes, as older messages load over it and where a link leads to it.
// What stands nowhere else keeps its line. FOLD_ENGINE=webkit: the iPhone's engine.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { atRest, engine, ready, startFold, type Fold, type Size } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

const check = test.skipIf(!ready)
let f: Fold, garden: { id: string }
const him = (channelId: string, content: string) => f.hub.twin.simulateUserMessage({ channelId, userId: f.hub.options.config.ownerUserId, content })
const bot = (channelId: string, content: string, options: object = {}) => f.hub.twin.simulateUserMessage({ channelId, userId: f.hub.options.config.botUserId, content, ...options })
/** Another agent's message as the chat's bot writes it out when it comes. */
const wrote = (channelId: string, words: string) => bot(channelId, `-# » **CLI:** ${words}`, { extra: { writer: { machine: 'studio', thread: garden.id } } })
const clock = () => new Date().toISOString().slice(11, 16)
const merged = (...parts: Array<[string, string?]>) => [`-# » Merged ${parts.length} queued messages`, ...parts.map(([words, who = 'CLI']) => `-# **${who}** ${clock()}: ${words}`)].join('\n')
const LONG = Array.from({ length: 200 }, (_, i) => `Shelf ${i + 1} is dry.`).join(' ')
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  garden = await f.demo.website.threads.create({ name: 'Garden pages' })
  await bot(garden.id, 'The fern is out.')
}, 120_000)
afterAll(async () => { await f?.stop() })

const row = (p: Page, id: string) => p.locator(`#m-${id}`)
const words = async (p: Page, id: string) => (await row(p, id).locator('.message-body > .steps').innerText()).replace(/\s+/g, ' ').trim()
/** Every message that had a row since the page was opened, however short. */
const rows = (p: Page) => p.evaluate(() => (window as unknown as { __rows: Set<string> }).__rows && [...(window as unknown as { __rows: Set<string> }).__rows])
async function open(size: Size, hash: string) {
  const p = await f.page(size, {}, size === 'desktop' ? {} : { touch: true, ios: true })
  if (engine === 'webkit') await pairedEvents(f, p)
  await p.addInitScript(() => {
    const seen = ((window as unknown as { __rows: Set<string> }).__rows = new Set())
    const look = () => { for (const e of document.querySelectorAll('[id^="m-"]')) seen.add(e.id.slice(2)) }
    new MutationObserver(look).observe(document, { subtree: true, childList: true })
  })
  await f.go(p, hash)
  return p
}
const SIZES = [['phone', 'phone'], ['tablet', { width: 1024, height: 1366 }], ['desktop', 'desktop']] as [string, Size][]

for (const [size, view] of SIZES) check(`${size}: what stands in the chat is not said again, as he opens it, as it comes and as older messages load`, async () => {
  const room = await f.demo.website.threads.create({ name: `Prices, ${size}` })
  await him(room.id, 'Which plants sell best?')
  await wrote(room.id, 'Fern, ivy and holly.')
  for (let i = 0; i < 130; i++) await bot(room.id, `Shelf ${i} is counted.`)
  await him(room.id, 'And put them in a row.')
  const echo = await bot(room.id, `${merged(['Fern, ivy and holly.'], ['And put them in a row.', 'Sam'])}\n-# Merged into one queued message`), after = await bot(room.id, 'They stand in a row now.')
  const p = await open(view, `#/c/${room.id}`)
  try {
    await row(p, after.id).waitFor()
    // While he looks: an agent's message, then all of them once more.
    const late = await wrote(room.id, 'The holly is sold.')
    await row(p, late.id).waitFor()
    const again = await bot(room.id, merged(['The holly is sold.'], ['Fern, ivy and holly.']))
    // The hub tells of it once more: a link in it has its preview.
    await f.hub.events.messageChanged(again.id)
    const end = await bot(room.id, 'I take it off the page.')
    await row(p, end.id).waitFor()
    // Up to the first message: what it repeats comes in with an older page, and nothing under it moves.
    const first = p.locator('.message', { hasText: 'Which plants sell best?' })
    await expect.poll(async () => {
      if (await first.count()) return true
      await p.locator('.chat-history').evaluate((el) => { el.scrollTop = 0 })
      return false
    }, { timeout: 30_000, interval: 150 }).toBe(true)
    await atRest(p, '.chat-history')
    const all = await rows(p)
    for (const id of [late.id, end.id, after.id]) expect(all).toContain(id)
    for (const id of [echo.id, again.id]) expect(all).not.toContain(id)
    expect(await p.locator('.message', { hasText: 'Merged' }).count()).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

check('what stands nowhere else keeps its line, with the block of who wrote it, and has it alone', async () => {
  const room = await f.demo.website.threads.create({ name: 'Shelves' })
  await him(room.id, 'Is the shed dry?')
  await wrote(room.id, 'The door is shut.')
  // One so long that its bot cut it: all of it stands in the other alone.
  const cut = await wrote(room.id, `${LONG.slice(0, 1900)}…`)
  const one = await bot(room.id, merged(['The door is shut.'], ['Is the shed dry?', 'Sam'], [LONG]))
  const two = await bot(room.id, merged(['Water the fern.'], ['The door is shut.'], ['Cut the ivy.']))
  const whole = await bot(room.id, `-# » Queued message\n-# **CLI** ${clock()}: The door is shut.`)
  const p = await open('desktop', `#/c/${room.id}`)
  try {
    await row(p, two.id).waitFor()
    expect(await words(p, one.id)).toMatch(/^Garden pages Shelf 1 is dry\. Shelf 2 is dry\./)
    expect(await row(p, one.id).locator('.steps a').getAttribute('href')).toMatch(new RegExp(`^#/c/${garden.id}/\\d+$`))
    await row(p, one.id).locator('.steps > button').click()
    await expect.poll(async () => (await row(p, one.id).locator('.relayed').innerText()).trim()).toBe(LONG)
    expect(await words(p, two.id)).toBe('2 messages Water the fern. Cut the ivy.')
    await row(p, two.id).locator('.steps > button').click()
    await expect.poll(() => row(p, two.id).locator('.relayed > *').allInnerTexts()).toEqual([`Another agent ${clock()}: Water the fern.`, `Another agent ${clock()}: Cut the ivy.`].map((text) => expect.stringContaining(text.slice(-16))))
    expect(await row(p, two.id).locator('.relayed').innerText()).not.toContain('The door is shut')
    expect(await row(p, whole.id).count()).toBe(0)
    expect(await words(p, cut.id)).toMatch(/^Garden pages Shelf 1 is dry\./)
  } finally { await p.context().close() }
}, 60_000)

for (const [size, view] of [SIZES[0]!, SIZES[2]!]) check(`${size}: a link, a quote and a search lead to the row before one that is not drawn`, async () => {
  const room = await f.demo.website.threads.create({ name: `Tools, ${size}` })
  for (let i = 0; i < 60; i++) await bot(room.id, `Tool ${i} is clean.`)
  await wrote(room.id, `The spade ${size} is in the shed.`)
  const before = await bot(room.id, 'I look for it there.')
  await bot(room.id, '-# ┣ read _shed.md_')
  const echo = await bot(room.id, merged([`The spade ${size} is in the shed.`]))
  for (let i = 0; i < 60; i++) await bot(room.id, `Hook ${i} is free.`)
  const quote = await bot(room.id, 'As it was said.', { messageReference: { message_id: echo.id, channel_id: room.id } })
  const p = await open(view, `#/c/${room.id}/${echo.id}`)
  try {
    const seen = () => row(p, before.id).evaluate((e) => { const r = e.getBoundingClientRect(), pane = e.closest('.messages')!.getBoundingClientRect(); return r.top >= pane.top - 1 && r.bottom <= pane.bottom + 1 })
    await expect.poll(async () => await row(p, before.id).count() === 1 && await seen(), { timeout: 15_000 }).toBe(true)
    // Nobody is told that it is gone or hidden.
    expect(await p.locator('.toast, .snackbar').allInnerTexts()).toEqual([])
    expect(await rows(p)).not.toContain(echo.id)
    await f.go(p, `#/c/${room.id}`)
    await p.reload()
    await row(p, quote.id).waitFor()
    await row(p, quote.id).locator('.reply-preview').click()
    await expect.poll(async () => await row(p, before.id).count() === 1 && await seen(), { timeout: 15_000 }).toBe(true)
    expect(await p.locator('.toast, .snackbar').allInnerTexts()).toEqual([])
    if (size !== 'desktop') return
    await f.go(p, `#/c/${garden.id}`)
    await p.keyboard.press('Control+Shift+F')
    await p.locator('.search-page-field input').fill('spade desktop')
    await p.locator(`[data-result="${echo.id}"]`).click()
    await expect.poll(async () => await row(p, before.id).count() === 1 && await seen(), { timeout: 15_000 }).toBe(true)
    expect(await rows(p)).not.toContain(echo.id)
  } finally { await p.context().close() }
}, 90_000)

for (const [size, view] of [SIZES[0]!, SIZES[2]!]) check(`${size}: what is new is counted and marked from the first message he can see`, async () => {
  const room = await f.demo.website.threads.create({ name: `Beds, ${size}` }), read = async () => (await f.hub.store.readState(f.owner))[room.id]
  for (let i = 0; i < 40; i++) await bot(room.id, `Bed ${i} is dug.`)
  const seen = await wrote(room.id, 'The beans are in.')
  const p = await open(view, `#/c/${room.id}`)
  try {
    const go = async (id: string) => { await p.evaluate((to) => { location.hash = `#/c/${to}` }, id); await p.locator(`.messages [id^="m-"]`).first().waitFor() }
    const fromEnd = () => p.locator('.messages').evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))
    await row(p, seen.id).waitFor()
    await expect.poll(read, { timeout: 15_000 }).toBe(seen.id)
    // It alone is new: there is nothing new to see, and the chat is read as it is opened.
    await go(garden.id)
    const echo = await bot(room.id, merged(['The beans are in.']))
    await go(room.id)
    await row(p, seen.id).waitFor()
    await expect.poll(read, { timeout: 15_000 }).toBe(echo.id)
    expect(await p.locator('.new-divider, .new-bar').count()).toBe(0)
    expect(await fromEnd()).toBeLessThanOrEqual(1)
    // It is the first of what is new: the line stands over the next.
    await go(garden.id)
    await bot(room.id, merged(['The beans are in.']))
    const first = await bot(room.id, 'I water them now.')
    for (let i = 0; i < 40; i++) await bot(room.id, `Bean ${i} has water.`)
    await go(room.id)
    await p.locator('.new-divider').waitFor({ state: 'attached' })
    expect(await p.locator('.new-divider').evaluate((line) => { let at = line.nextElementSibling; while (at && !at.id.startsWith('m-')) at = at.nextElementSibling; return at?.id })).toBe(`m-${first.id}`)
    // On a phone the line itself says it, and the bar is gone.
    if (size === 'desktop') await expect.poll(() => p.locator('.new-bar-jump').innerText()).toMatch(/^41 new messages/)
  } finally { await p.context().close() }
}, 90_000)

check('the Inbox counts and shows what stands in the chat', async () => {
  const room = await f.demo.website.threads.create({ name: 'Greenhouse' })
  await wrote(room.id, 'The glass is clean.')
  await bot(room.id, merged(['The glass is clean.']))
  await bot(room.id, 'I open the roof.')
  const p = await open('desktop', `#/c/${garden.id}`)
  try {
    await p.locator('.user-panel > .inbox-button').click()
    await p.getByRole('tab', { name: /Unreads/ }).click()
    const card = p.locator('.unread-chat', { hasText: 'Greenhouse' }), lines = () => card.locator('.cm-text').allInnerTexts().then((all) => all.map((text) => text.replace(/\s+/g, ' ').trim()))
    const asked: string[] = []
    await expect.poll(lines).toEqual(['I open the roof.', '» CLI: The glass is clean.'])
    expect(await card.locator('.inbox-title .count-badge').innerText()).toBe('2')
    // As it comes: nothing is said twice, and the chat is not read again for it.
    p.on('request', (r) => { if (r.url().includes(`/channels/${room.id}/messages?`)) asked.push(r.url()) })
    await bot(room.id, merged(['The glass is clean.']))
    await bot(room.id, 'It is open.')
    await expect.poll(lines).toEqual(['It is open.', 'I open the roof.', '» CLI: The glass is clean.'])
    expect(await card.locator('.inbox-title .count-badge').innerText()).toBe('3')
    await bot(room.id, merged(['The glass is clean.']))
    await p.waitForTimeout(600)
    expect(await card.locator('.inbox-title .count-badge').innerText()).toBe('3')
    expect(asked).toEqual([])
  } finally { await p.context().close() }
}, 60_000)
