// One agent asks another (the hub's docs/questions.md): a line in both chats says who asked whom, what, and how it stands.
// Open in the asking chat it stands at the end, and the answer comes in its very place; in the asked chat it is the
// question's own message. Without the hub's word for it (`liaison-v1`) the messages stand as they are.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, ready, startFold, still, type Fold, type Size } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'
import { pairedEvents } from './paired-events.ts'

const check = test.skipIf(!ready)
let f: Fold, shop: { id: string }, shops: Record<'phone' | 'desktop', { id: string }>, login: { id: string }
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const thread = async (name: string, words: string) => {
    const t = await f.demo.website.threads.create({ name })
    await t.send(words)
    return t
  }
  const asking = () => thread('Shop checkout', 'I will ask the login page how long its link lives before I write the text.')
  shop = await asking()
  shops = { phone: await asking(), desktop: await asking() }
  login = await thread('Login page', 'The sign-in link works on every browser now.')
}, 120_000)
afterAll(async () => { await f?.stop() })

type Row = Record<string, unknown> & { id: string }
const ASK = 'Does the sign-in link end at some time, and what does somebody see who opens an old one?'
// What the hub keeps of each chat's questions, and its messages about them.
const lists = new Map<string, Row[]>()
const question = (id: string, change: Record<string, unknown> = {}): Row => ({ id, direction: 'asks', other: { id: login.id, name: 'Login page', computer: 'workstation' }, text: ASK, state: 'waits', for_person: false, asleep_until: null, asked_at: Date.now(), ended_at: null, round: 1, ...change })
const say = (thread: string, rows: Row[]) => { lists.set(thread, rows); f.hub.events.send('THREAD_QUESTIONS', { thread }, { channelId: thread }) }
const envelope = (thread: string, content: string, options: object) =>
  f.hub.twin.simulateUserMessage({ channelId: thread, userId: f.hub.options.config.botUserId, content, embeds: [{ footer: { text: `kimaki-send-v2:${JSON.stringify({ requestId: 'ab12', options })}` } }] })

async function open(size: Size, thread: string, on = true) {
  const p = await f.page(size, { theme: process.env['FOLD_LIGHT'] ? 'light' : 'vocorum' }, size === 'desktop' ? {} : { touch: true, ios: true })
  if (engine === 'webkit') await pairedEvents(f, p)
  const asked: string[] = []
  await rewriteState(p, (state) => ({ ...state, features: [...(state.features ?? []).filter((x) => x !== 'liaison-v1'), ...(on ? ['liaison-v1'] : [])] }))
  await p.route('**/client/channels/*/questions', (r) => { const id = new URL(r.request().url()).pathname.split('/').at(-2)!; asked.push(id); return r.fulfill({ json: { questions: lists.get(id) ?? [] } }) })
  await f.go(p, `#/c/${thread}`)
  await p.locator('.chat-history .message').first().waitFor()
  return { p, asked }
}
const lines = (p: Page) => p.locator('.ask')
const said = async (p: Page) => (await lines(p).allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())

for (const size of ['phone', 'desktop'] as const) check(`${size}: the asking chat says whom its agent asked and how it stands, Stop takes it back, and the answer comes in the line's place`, async () => {
  const shop = shops[size]
  const { p } = await open(size, shop.id)
  const stops: string[] = []
  await p.route('**/client/questions/*/stop', (r) => { stops.push(new URL(r.request().url()).pathname); return r.fulfill({ json: { id: 'q1', state: 'stopped' } }) })
  try {
    expect(await lines(p).count()).toBe(0)
    say(shop.id, [question('q1')])
    await lines(p).waitFor()
    expect((await said(p))[0]).toMatch(/^Asked Login page: “Does the sign-in link end .*” waits Stop /)
    await still(p, `asked-waits-${size}`)
    say(shop.id, [question('q1', { state: 'answering' })])
    await expect.poll(async () => (await said(p))[0]).toMatch(/ answering Stop /)
    say(shop.id, [question('q1', { state: 'answering', for_person: true })])
    await expect.poll(async () => (await said(p))[0]).toMatch(/ waits for you there Stop /)
    // Its end follows the newest message, whatever the agent writes meanwhile.
    await f.hub.twin.simulateUserMessage({ channelId: shop.id, userId: f.hub.options.config.botUserId, content: `Meanwhile I wrote the rest (${size}).` })
    await p.getByText(`Meanwhile I wrote the rest (${size}).`).waitFor()
    say(shop.id, [question('q1', { state: 'answering' })])
    await expect.poll(async () => (await said(p))[0]).toMatch(/ answering Stop /)
    await still(p, `asked-answering-${size}`)
    const place = () => lines(p).evaluate((el) => { const own = el.getBoundingClientRect(), before = [...document.querySelectorAll('.chat-history .message')].findLast((m) => m.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING && !m.contains(el))!.getBoundingClientRect(); return Math.round(own.top - before.bottom) })
    const stood = await place()
    await p.getByRole('button', { name: 'Stop the question to Login page' }).click()
    await expect.poll(() => stops).toEqual(['/client/questions/q1/stop'])
    // The answer was there first: it stands under the line, and nothing says it twice.
    await envelope(shop.id, `**Login page** answers "${ASK}":\n\nYes: it ends after **15 minutes**. An old one opens a page with one button that sends a new link.`, { answers: { id: 'q1', thread: login.id, state: 'answered' } })
    await p.getByText('it ends after').waitFor()
    expect(await lines(p).count()).toBe(1)
    say(shop.id, [question('q1', { state: 'answered', ended_at: Date.now() })])
    await expect.poll(async () => (await said(p))[0]).toMatch(/ answered \d/)
    expect(await p.getByText('Login page answers').count()).toBe(0)
    expect(await p.getByRole('button', { name: /^Stop the question/ }).count()).toBe(0)
    expect(Math.abs((await place()) - stood)).toBeLessThanOrEqual(1)
    await still(p, `asked-answered-${size}`)
    // Words that fit have nothing more to show.
    say(shop.id, [question('q2', { text: 'Is it one page for all?' })])
    await expect.poll(async () => (await lines(p).allInnerTexts()).at(-1)?.replace(/\s+/g, ' ')).toMatch(/^Asked Login page: “Is it one page for all\?” waits Stop /)
    // The other chat is one press away.
    await lines(p).locator('a').first().click()
    await expect.poll(() => p.evaluate(() => location.hash)).toContain(login.id)
  } finally { await p.context().close(); lists.clear() }
}, 60_000)

for (const size of ['phone', 'desktop'] as const) check(`${size}: in the asked chat the question's own message is the line; a long one shows two lines until he asks for all`, async () => {
  const id = `l-${size}`, long = `${ASK} ${'I also need the exact words it shows, and whether a second link ends the first. '.repeat(6)}`.trim()
  const m = await envelope(login.id, long, { question: id, asker: { thread: shop.id, name: 'Shop checkout', computer: 'workstation' } })
  const asks = (change: Record<string, unknown>) => question(id, { direction: 'is_asked', other: { id: shop.id, name: 'Shop checkout', computer: 'workstation' }, text: long, ...change })
  lists.set(login.id, [asks({ state: 'answering' })])
  const { p } = await open(size, login.id)
  try {
    const line = p.locator(`#m-${m.id} .ask`)
    await expect.poll(() => line.innerText().then((t) => t.replace(/\s+/g, ' '))).toMatch(/^Shop checkout asks: “.*” answering Stop /)
    const height = () => line.locator('.ask-words').evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)))
    expect(await height()).toBe(2)
    await still(p, `asks-${size}`)
    await line.locator('.ask-words [role=button]').click({ position: { x: 40, y: 30 } })
    await expect.poll(height).toBeGreaterThan(2)
    await line.locator('.ask-words [role=button]').press('Enter')
    await expect.poll(height).toBe(2)
    // As bright as any message: it is what this agent works on.
    expect(await line.locator('.ask-words').evaluate((el) => getComputedStyle(el).color)).toBe(await p.locator('.chat-history .message .markdown').first().evaluate((el) => getComputedStyle(el).color))
    say(login.id, [asks({ state: 'failed', reason: 'person', ended_at: Date.now() })])
    await expect.poll(() => line.innerText().then((t) => t.replace(/\s+/g, ' '))).toMatch(/ no answer: somebody else wrote here /)
    // Another thread he may not see has no name.
    say(login.id, [asks({ state: 'stopped', other: null, ended_at: Date.now() })])
    await expect.poll(() => line.innerText().then((t) => t.replace(/\s+/g, ' '))).toMatch(/^Another thread asks: .* stopped /)
    expect(await line.locator('a').count()).toBe(0)
  } finally { await p.context().close(); lists.clear() }
}, 60_000)

check('phone: four open questions stand close at the end, three and how many more, and leave the last message in sight', async () => {
  const shop = shops.phone
  lists.set(shop.id, [1, 2, 3, 4].map((n) => question(`m${n}`, { state: n === 1 ? 'answering' : 'waits', asked_at: Date.now() + n })))
  const { p } = await open('phone', shop.id)
  try {
    const rows = p.locator('.ask-row.several')
    await expect.poll(() => rows.count()).toBe(3)
    await still(p, 'asked-several-phone')
    const box = async (l: Locator) => (await l.boundingBox())!
    const last = await box(p.locator('.chat-history .message').last()), header = await box(p.locator('.chat-header')), first = await box(rows.first()), third = await box(rows.last())
    expect(last.y).toBeGreaterThanOrEqual(header.y + header.height)
    expect(third.y + third.height - first.y).toBeLessThanOrEqual(170)
    await p.getByRole('button', { name: '1 more' }).click()
    await expect.poll(() => rows.count()).toBe(4)
  } finally { await p.context().close(); lists.clear() }
}, 60_000)

check('an end the hub no longer lists still says what was asked and how it ended; an older hub leaves the messages as they are and is not asked', async () => {
  await envelope(shop.id, `**Login page** did not answer "${ASK}": its run was cut off by a restart.`, { answers: { id: 'gone-from-the-list', thread: login.id, state: 'failed', reason: 'restart' } })
  await envelope(shop.id, '**Login page** answers "Is it one page for all?":\n\nOne page for all.', { answers: { id: 'as-old', thread: login.id, state: 'answered' } })
  const now = await open('desktop', shop.id)
  try {
    await expect.poll(async () => (await said(now.p)).at(-2)).toMatch(/^Asked Login page: “Does the sign-in link end .*” no answer: a restart cut it off /)
    expect((await said(now.p)).at(-1)).toMatch(/^Asked Login page: “Is it one page for all\?” answered /)
  } finally { await now.p.context().close() }
  const before = await open('desktop', shop.id, false)
  try {
    await before.p.getByText('did not answer').waitFor()
    expect(await lines(before.p).count()).toBe(0)
    expect(before.asked).toEqual([])
  } finally { await before.p.context().close() }
}, 60_000)
