// A thread's agent has an area of its own on a phone: the first tab of the thread's page, its members apart in theirs. On a
// computer what only that had stands in the thread's menu: its model, reasoning and context first, Wake while it sleeps, and
// Stop at the end while it works.
import { ChannelType } from 'discord.js'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { heardText, pairedDevice, rewriteState, seenText, shownText, shownTexts, waitFor } from './helpers.ts'
import { kimakiModel, MODELS } from './kimaki-model-bot.ts'
import { about, says } from './scale-page-kit.ts'

let f: Fold, pier = '', mill = '', plain = '', bare = '', fresh = '', long = '', dm = '', epoch = '', seq = 0
/** The commands its bot was given. */
const ran: string[] = []
const bot = async (path: string, method: string, body: unknown) => {
  const r = await fetch(`${f.hub.localUrl}/hub/${path}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect(r.ok, path).toBe(true)
  return r.json().catch(() => null)
}
beforeAll(async () => {
  if (!ready || !behaviour) return
  f = await startFold()
  const { kimaki } = f.demo
  MODELS.unshift({ value: 'anthropic/claude-opus-5-6', name: 'Anthropic · Claude Opus 5.6', label: 'Claude Opus 5.6', levels: ['low', 'high', 'max'] })
  await kimakiModel(f.demo, () => 'anthropic/claude-opus-5-6')
  const kept = [...(await kimaki.guild.commands.fetch()).values()].map((c) => c.toJSON() as { name: string; description: string })
  await kimaki.guild.commands.set([...kept, { name: 'compact', description: 'Compact the session context' }])
  kimaki.client.on('interactionCreate', (i) => {
    if (!i.isChatInputCommand() || !['compact', 'abort'].includes(i.commandName)) return
    ran.push(`${i.commandName} ${i.channelId}`)
    void i.reply('Done.')
  })
  epoch = (await bot('hello', 'POST', { features: ['live', 'delivery', 'activity-v1'] })).activityEpoch
  const from = await f.hub.twin.simulateUserMessage({ channelId: kimaki.id, userId: f.owner, content: 'Light the harbour' })
  const a = await kimaki.threads.create({ name: 'Pier', startMessage: from.id }), b = await kimaki.threads.create({ name: 'The old mill at the far end of the harbour' })
  pier = a.id; mill = b.id
  await b.send('-# *harbour ⋅ main ⋅ 12s ⋅ 4% ⋅ claude-opus-5-6#high ⋅ build*')
  await a.send('-# *using anthropic/claude-opus-5-6 high ⋅ build*')
  await a.send(`The lamps are done, <#${b.id}> has the rest.`)
  await a.send('All lit.\n-# *harbour ⋅ main ⋅ 3m 11s ⋅ 62% ⋅ claude-opus-5-6#high ⋅ build*')
  for (const id of [pier, mill]) await waitFor(() => f.hub.sessions.summaryOf(id)?.machine)
  for (const n of [1, 2, 3, 4]) {
    const r = await fetch(`${f.hub.localUrl}/hub/workspace/${pier}/items/plan-${n}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': `Plan ${n}` }, body: `<!doctype html><title>Plan ${n}</title><h1>Plan ${n}</h1>` })
    expect(r.ok).toBe(true)
  }
  plain = kimaki.id
  // One where no agent is, one whose first run has not ended, and one near its end on a model with a long name.
  const notes = await kimaki.guild.channels.create({ name: 'notes', type: ChannelType.GuildText })
  const c = await notes.threads.create({ name: 'What to buy' }), d = await kimaki.threads.create({ name: 'First run' }), e = await kimaki.threads.create({ name: 'The long pier' })
  bare = c.id; fresh = d.id; long = e.id
  await f.hub.twin.simulateUserMessage({ channelId: bare, userId: f.owner, content: 'Paint, rope, two lamps.' })
  await d.send('-# *using anthropic/claude-opus-5-6 high ⋅ build*')
  await d.send('-# ┣ read lamps.md')
  await e.send('-# *using anthropic/claude-opus-5-6-extended-thinking-preview-20261104 high ⋅ build*')
  await e.send('Nearly there.\n-# *harbour ⋅ main ⋅ 41m 2s ⋅ 91% ⋅ claude-opus-5-6-extended-thinking-preview-20261104#high ⋅ build*')
  for (const id of [fresh, long]) await waitFor(() => f.hub.sessions.summaryOf(id)?.machine)
  const owner = await pairedDevice(f.hub, 'pier-desk')
  const { user } = await owner.json(`/client/guilds/${f.hub.options.config.guildId}/invites`, { method: 'POST', json: { username: 'robin' } })
  dm = (await owner.json('/client/dms', { method: 'POST', json: { user_id: user.id } })).id
}, 120_000)
afterAll(async () => { await f?.stop() })

const cards = (p: Page) => p.locator('.side-panel .panel-body')
const row = (p: Page, name: string) => cards(p).locator('.agent-row', { has: p.locator('.agent-name', { hasText: name }) })
/** The agent sleeps, as its machine's report has it. */
const asleep = (p: Page, more: object = {}) => p.route('**/client/overview*', async (route) => {
  const response = await route.fetch(), body = await response.json()
  await route.fulfill({ response, json: { ...body, sessions: body.sessions.map((s: { id: string }) => (s.id === pier ? { ...s, state: 'idle', sendChoice: true, sleep: { until: Date.now() + 3_600_000, reason: 'The paint has to dry' }, ...more } : s)) } })
})

test.skipIf(!behaviour)('a phone: a thread\'s page opens on its agent, and what it names opens from there', async () => {
  const p = await f.page('phone', {}, { touch: true })
  const open = async () => { await p.locator('.chat-header .chat-title').tap(); await row(p, 'Context').waitFor() }
  try {
    await f.go(p, `#/c/${pier}`)
    await open()
    expect(await shownTexts(p.getByRole('tab'))).toEqual(['Agent', 'Members', 'Media', 'Pins', 'Links', 'Files'])
    expect(await p.locator('.agent-now').innerText()).toMatch(/^Idle\s+Last run 3m 11s, ended \d/)
    expect(await row(p, 'Context').innerText()).toContain('62% used')
    expect(await p.getByRole('meter', { name: 'Context in use' }).getAttribute('aria-valuenow')).toBe('62')
    await row(p, 'The old mill').waitFor()
    await row(p, 'All 4').waitFor()
    expect((await shownTexts(cards(p).locator('.panel-section'))).map((s) => s.replace(/\s*\d+$/, ''))).toEqual(['Works with', 'Its pages'])
    // Each page has the sign of what it is, and the row to all of them has none.
    expect(await cards(p).locator('.agent-card').last().locator('.agent-row').evaluateAll((all) => all.map((el) => !!el.querySelector('.agent-sign')))).toEqual([true, true, true, false])
    expect(await cards(p).locator('.member').count()).toBe(0)
    // Nothing here is under a finger's size, runs out of its card, or is cut where there is room.
    for (const el of await cards(p).locator('button.agent-row').all()) expect((await el.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    // A button is drawn 32 tall and taken over 44.
    for (const el of await cards(p).locator('.agent-card .button').all()) expect(await el.evaluate((b) => [b.getBoundingClientRect().height, parseFloat(getComputedStyle(b, '::before').height)])).toEqual([32, 44])
    expect(await cards(p).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    expect(await cards(p).locator('.agent-value').evaluateAll((all) => all.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent))).toEqual([])
    // Compact says first what it does.
    await p.getByRole('button', { name: 'Compact' }).tap()
    await p.getByText('Compact the context?').waitFor()
    expect(ran).toEqual([])
    await p.getByRole('menuitem', { name: 'Compact' }).or(p.locator('.sheet').getByRole('button', { name: 'Compact', exact: true })).last().tap()
    await expect.poll(() => ran.splice(0)).toEqual([`compact ${pier}`])
    // A thread it works with; Back is at the agent again.
    await row(p, 'The old mill').tap()
    await expect.poll(() => p.evaluate(() => location.hash)).toBe(`#/c/${mill}`)
    await p.waitForTimeout(500)
    await p.goBack()
    await expect.poll(() => p.evaluate(() => location.hash)).toContain(pier)
    await row(p, 'Plan 4').tap()
    await expect.poll(() => p.evaluate(() => location.hash)).toContain('?w=plan-4')
    await p.frameLocator('.wsp-frame').getByRole('heading', { name: 'Plan 4' }).waitFor()
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('an agent that sleeps says until when and why, and Wake writes to it', async () => {
  const p = await f.page('phone', {}, { touch: true })
  try {
    await asleep(p)
    await f.go(p, `#/c/${pier}`)
    await p.reload()
    await p.locator('.chat-header .chat-title').tap()
    await expect.poll(async () => (await shownTexts(p.locator('.agent-now .agent-words > :is(b, .agent-under)'))).join(' | ')).toMatch(/^Asleep until .+ \| The paint has to dry$/)
    await p.getByRole('button', { name: 'Wake' }).tap()
    await expect.poll(async () => (await f.hub.twin.prisma.message.findMany({ where: { channelId: pier } })).filter((m) => m.content === 'Wake up and go on.').length).toBe(1)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('an agent that rests and sleeps while its work goes on says all three, and what works with it says when it wakes', async () => {
  const p = await f.page('phone', {}, { touch: true })
  try {
    await asleep(p, { activity: { source: 'agent', working: false, background: 2 } })
    await f.go(p, `#/c/${pier}`)
    await p.reload()
    await p.locator('.chat-header .chat-title').tap()
    const under = p.locator('.agent-now .agent-under')
    await expect.poll(() => heardText(under)).toMatch(/^2 running Asleep until \d\d:\d\d · The paint has to dry$/)
    expect(await shownText(p.locator('.agent-now b'))).toBe('In the background')
    expect(await seenText(under.locator('.tally').last())).toMatch(/^\d\d:\d\d · The paint has to dry$/)
    await p.getByRole('button', { name: 'Wake' }).waitFor()
    await f.go(p, `#/c/${mill}`)
    await p.locator('.chat-header .chat-title').tap()
    await p.getByRole('button', { name: 'More options' }).tap()
    await p.locator('.sheet-item', { hasText: 'Linked sessions' }).tap()
    await expect.poll(() => heardText(p.locator('.link-item', { hasText: 'Pier' }).locator('.link-where'))).toMatch(/ · Asleep until \d\d:\d\d · The paint has to dry$/)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a phone: the members have the next tab, and nothing of the agent; a channel opens on its members and has no other', async () => {
  const p = await f.page('phone', {}, { touch: true })
  try {
    await f.go(p, `#/c/${pier}`)
    await p.locator('.chat-header .chat-title').tap()
    await p.getByRole('tab', { name: 'Members' }).tap()
    await cards(p).locator('.member').first().waitFor()
    expect(await p.locator('.agent-card').count()).toBe(0)
    await f.go(p, `#/c/${plain}`)
    await p.locator('.chat-header .chat-title').tap()
    await cards(p).locator('.member').first().waitFor()
    expect((await shownTexts(p.getByRole('tab')))[0]).toBe('Members')
    expect(await p.getByRole('tab', { name: 'Agent' }).count()).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

/** What its machine says of it: at work or not, asleep or not. */
const works = (running: boolean) => bot('activity', 'PUT', { epoch, seq: ++seq, threads: [{ id: pier, running, workers: false, waiting: false }] })
const sleeps = (on: boolean) => bot(`queues/${pier}`, 'PUT', { seq: ++seq, merge_auto: false, sleep: on ? { until: Date.now() + 3_600_000, reason: 'The paint has to dry' } : null, left: [], items: [] })

const bar = (p: Page, name: string) => p.locator('.chat-actions').getByRole('button', { name, exact: true })
const menu = (p: Page) => p.locator('.sheet-layer .sheet:not(.sheet-fly)')
const beside = (p: Page) => p.locator('.sheet-fly')
const item = (p: Page, name: string) => menu(p).locator('.sheet-item', { has: p.locator('.sheet-item-text', { hasText: new RegExp(`^${name}`) }) })
/** The open menu as it reads, group by group: each row, what it is set to, and whether it leads on. */
async function groups(p: Page) {
  await menu(p).locator('.sheet-item').first().waitFor()
  return menu(p).locator(':scope > .sheet-group').evaluateAll((all) => all.map((group) => [...group.children].map((row) => [row.querySelector('.sheet-item-text')!.firstChild!.textContent, row.querySelector('.sheet-value')?.textContent, row.querySelector('.sheet-more path') && '›'].filter(Boolean).join(' '))))
}
/** Where the menu and all that is in its rows stands. */
const stands = (p: Page) => menu(p).evaluate((el) => [el, ...el.querySelectorAll('.sheet-item, .sheet-item > *')].map((one) => { const r = one.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((n) => Math.round(n * 10) / 10) }))
const AGENT = ['Model Claude Opus 5.6 ›', 'Reasoning High ›', 'Context 62% used ›']
const computer = (size: Parameters<Fold['page']>[0] = 'desktop') => f.page(size)
/** Until a chat's messages are there: how full its agent's context is comes with them, and a menu keeps the rows it opened with. */
const read = (p: Page, newest: string, where = '.app > .chat') => p.locator(where).getByText(newest).last().waitFor()
const open = async (p: Page, id: string, newest = 'All lit.') => { await f.go(p, `#/c/${id}`); await read(p, newest) }

test.skipIf(!behaviour)('a computer: no button and no column; model, reasoning and context stand first in the thread\'s menu, each on one line, and nothing of it moves once it is open', async () => {
  const p = await computer()
  try {
    await open(p, pier)
    await bar(p, 'More').waitFor()
    const order = await p.locator('.chat-actions .icon-button').evaluateAll((all) => all.map((el) => (el.getAttribute('aria-label') ?? '').replace(/:.*/, '')))
    expect(order.slice(order.indexOf('Pinned Messages')).slice(0, 4)).toEqual(['Pinned Messages', 'Members', 'Workspace', 'More'])
    await bar(p, 'More').click()
    expect((await groups(p)).slice(0, 2)).toEqual([AGENT, expect.arrayContaining(['Give to My Agent…'])])
    const opened = await stands(p)
    const rows = await menu(p).locator('.sheet-item').evaluateAll((all) => all.map((el) => {
      const of = (s: string) => { const r = el.querySelector(s)?.getBoundingClientRect(); return r && { right: Math.round(r.right), middle: (r.top + r.bottom) / 2 } }
      const value = el.querySelector('.sheet-value')
      return { tall: el.getBoundingClientRect().height, words: of('.sheet-item-text')!, value: of('.sheet-value'), more: of('.sheet-more'), cut: Boolean(value && value.scrollWidth > value.clientWidth) }
    }))
    const agent = rows.slice(0, 3)
    expect(agent.map((r) => r.tall)).toEqual(Array(3).fill(rows[3]!.tall))
    expect(new Set(agent.map((r) => r.value!.right)).size).toBe(1)
    expect(new Set(agent.map((r) => r.more!.right)).size).toBe(1)
    for (const r of agent) expect(Math.abs(r.value!.middle - r.words.middle)).toBeLessThan(1)
    expect(agent.map((r) => r.cut)).toEqual([false, false, false])
    // Its sign is full to that share, and as large as the others.
    expect(await item(p, 'Context').locator('.usage-ring > i').evaluate((el) => getComputedStyle(el).getPropertyValue('--part'))).toBe('0.62')
    expect(await menu(p).locator('.sheet-item > :first-child:is(svg, .usage-ring)').evaluateAll((all) => [...new Set(all.map((el) => { const r = el.getBoundingClientRect(); return `${r.width} by ${r.height}` }))])).toEqual(['20 by 20'])
    await p.waitForTimeout(700)
    expect(await stands(p)).toEqual(opened)
    await p.keyboard.press('Escape')
    await menu(p).waitFor({ state: 'detached' })
    // The title's own menu is the same one.
    await p.locator('.chat-header .chat-title').click({ button: 'right' })
    expect((await groups(p))[0]).toEqual(AGENT)
    expect(await p.locator('.side-panel').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a computer: the question stands beside Context; by the keyboard Escape closes it first, then the menu, and "…" has the focus again', async () => {
  const p = await computer()
  const focus = () => p.evaluate(() => { const el = document.activeElement!; return el.querySelector('.sheet-item-text')?.textContent && !el.matches('.sheet') ? el.querySelector('.sheet-item-text')!.textContent : el.getAttribute('aria-label') ?? (el.matches('.sheet-answer') ? el.textContent : null) })
  try {
    await open(p, pier)
    await bar(p, 'More').focus()
    await p.keyboard.press('Enter')
    await expect.poll(focus).toBe('Model')
    for (const name of ['Reasoning', 'Context']) { await p.keyboard.press('ArrowDown'); expect(await focus()).toBe(name) }
    await p.keyboard.press('ArrowRight')
    expect(await shownText(beside(p))).toMatch(/^Compact the context\?\s+The agent goes on with a summary of this thread in place of all of it\.\s+Compact$/)
    // It costs what cannot be taken back: the keyboard comes in with nothing to press under it.
    await expect.poll(focus).toBe('Compact the context?')
    await p.keyboard.press('Enter')
    await p.waitForTimeout(300)
    expect([await beside(p).count(), ran]).toEqual([1, []])
    await p.keyboard.press('Escape')
    await beside(p).waitFor({ state: 'detached' })
    expect(await focus()).toBe('Context')
    await p.keyboard.press('Escape')
    await menu(p).waitFor({ state: 'detached' })
    await expect.poll(focus).toBe('More')
    // Asked and answered by the keyboard alone, and by the mouse.
    await p.keyboard.press('Enter')
    await expect.poll(focus).toBe('Model')
    for (const key of ['ArrowDown', 'ArrowDown', 'Enter']) await p.keyboard.press(key)
    await expect.poll(focus).toBe('Compact the context?')
    await p.keyboard.press('ArrowDown')
    expect(await focus()).toBe('Compact')
    await p.keyboard.press('Enter')
    await expect.poll(() => ran.splice(0)).toEqual([`compact ${pier}`])
    await menu(p).waitFor({ state: 'detached' })
    await bar(p, 'More').click()
    await item(p, 'Context').hover()
    await beside(p).getByRole('button', { name: 'Compact' }).click()
    await expect.poll(() => ran.splice(0)).toEqual([`compact ${pier}`])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a computer: while it works Stop is the last row, apart from Leave Thread, as in the list; the run over, it is faint where it stood and stops nothing', async () => {
  const p = await computer()
  const looks = () => item(p, 'Stop the Run').evaluate((el) => { const s = getComputedStyle(el); return [el.textContent, s.color, el.querySelector('svg')!.innerHTML] })
  try {
    await works(true)
    await open(p, pier)
    await expect.poll(() => shownText(p.locator('.status-line'))).toMatch(/is working/)
    await p.locator(`.channel-list [data-nav="${pier}"]`).last().click({ button: 'right' })
    expect((await groups(p)).at(-1)).toEqual(['Stop the Run'])
    const listed = await looks()
    await p.keyboard.press('Escape')
    await menu(p).waitFor({ state: 'detached' })
    await bar(p, 'More').focus()
    await p.keyboard.press('Enter')
    expect((await groups(p)).slice(-2)).toEqual([['Leave Thread'], ['Stop the Run']])
    expect(await looks()).toEqual(listed)
    // The keyboard is on it as the run ends, and stays there.
    await p.keyboard.press('ArrowUp')
    const before = await stands(p)
    await works(false)
    await expect.poll(() => item(p, 'Stop the Run').getAttribute('aria-disabled')).toBe('true')
    expect(await stands(p)).toEqual(before)
    expect(Number(await item(p, 'Stop the Run').evaluate((el) => getComputedStyle(el).opacity))).toBeLessThan(0.7)
    expect(await p.evaluate(() => document.activeElement!.textContent)).toBe('Stop the Run')
    await p.keyboard.press('Enter')
    await item(p, 'Stop the Run').click({ force: true })
    await p.waitForTimeout(300)
    expect([await menu(p).count(), ran]).toEqual([1, []])
    await p.keyboard.press('Escape')
    await menu(p).waitFor({ state: 'detached' })
    await bar(p, 'More').click()
    expect((await groups(p)).at(-1)).toEqual(['Leave Thread'])
    // An open menu keeps the rows it came with: one that begins to work gets none.
    const at = await stands(p)
    await works(true)
    await expect.poll(() => shownText(p.locator('.status-line'))).toMatch(/is working/)
    expect(await stands(p)).toEqual(at)
    await p.keyboard.press('Escape')
    await menu(p).waitFor({ state: 'detached' })
    await bar(p, 'More').click()
    // Over under the pointer, it is lit no more; at work again, it stops that run.
    const stop = item(p, 'Stop the Run'), lit = () => stop.evaluate((el) => getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)')
    await stop.hover()
    await expect.poll(lit).toBe(true)
    await works(false)
    await expect.poll(lit).toBe(false)
    await works(true)
    await expect.poll(lit).toBe(true)
    await stop.click()
    await expect.poll(() => ran.splice(0)).toEqual([`abort ${pier}`])
    await menu(p).waitFor({ state: 'detached' })
    // By the keys alone.
    await bar(p, 'More').focus()
    await p.keyboard.press('Enter')
    await stop.waitFor()
    await p.keyboard.press('ArrowUp')
    await expect.poll(() => p.evaluate(() => document.activeElement!.textContent)).toBe('Stop the Run')
    await p.keyboard.press('Enter')
    await expect.poll(() => ran.splice(0)).toEqual([`abort ${pier}`])
  } finally { await works(false); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a computer: while it sleeps Wake is the fourth row, and writes to it; awake, the row is faint where it stood', async () => {
  const p = await computer()
  const woken = async () => (await f.hub.twin.prisma.message.findMany({ where: { channelId: pier } })).filter((m) => m.content === 'Wake up and go on.').length
  const asleep = p.locator('.status-line .tally[data-tip^="Asleep until"]')
  try {
    await sleeps(true)
    await open(p, pier)
    await asleep.waitFor()
    const said = await woken()
    await bar(p, 'More').click()
    expect((await groups(p))[0]).toEqual([...AGENT, 'Wake'])
    const before = await stands(p)
    await sleeps(false)
    await expect.poll(() => item(p, 'Wake').getAttribute('aria-disabled')).toBe('true')
    expect(await stands(p)).toEqual(before)
    await item(p, 'Wake').click({ force: true })
    await p.waitForTimeout(300)
    expect([await menu(p).count(), await woken()]).toEqual([1, said])
    await p.keyboard.press('Escape')
    await menu(p).waitFor({ state: 'detached' })
    await bar(p, 'More').click()
    expect((await groups(p))[0]).toEqual(AGENT)
    await p.keyboard.press('Escape')
    await menu(p).waitFor({ state: 'detached' })
    await sleeps(true)
    await asleep.waitFor()
    await bar(p, 'More').click()
    await item(p, 'Wake').click()
    await expect.poll(woken).toBe(said + 1)
  } finally { await sleeps(false); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the lists keep Model and Reasoning as they were, and say nothing of the context', async () => {
  const p = await computer()
  try {
    await open(p, pier)
    const listed = p.locator(`.channel-list [data-nav="${pier}"]`).last()
    await listed.click({ button: 'right' })
    const all = (await groups(p)).flat()
    expect(all).toEqual(expect.arrayContaining(['Model ›', 'Reasoning ›']))
    expect(all.filter((row) => /^(Context|Wake)/.test(row))).toEqual([])
    expect(await menu(p).locator('.sheet-sub-label').allInnerTexts()).toEqual(expect.arrayContaining(['Claude Opus 5.6', 'High']))
    expect(await menu(p).locator('.sheet-value').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a computer: with no agent there, a channel, a direct message, a guest: no such row, no empty group', async () => {
  const none = async (p: Page, where: string) => {
    await bar(p, 'More').click()
    const all = await groups(p)
    expect(all.flat().filter((row) => /^(Change |Model|Reasoning|Context|Wake|Stop the Run)/.test(row)), where).toEqual([])
    expect(all.filter((group) => !group.length), where).toEqual([])
    expect(await menu(p).locator(':scope > .sheet-group').first().evaluate((el) => getComputedStyle(el).borderTopWidth), where).toBe('0px')
    await p.keyboard.press('Escape')
    await menu(p).waitFor({ state: 'detached' })
  }
  const p = await computer()
  try {
    await open(p, bare, 'Paint, rope, two lamps.')
    await none(p, 'a thread without an agent')
    await f.go(p, `#/c/${plain}`)
    await none(p, 'a channel')
    await f.go(p, `#/c/${dm}`)
    await none(p, 'a direct message')
  } finally { await p.context().close() }
  // A guest who may write there.
  const guest = await computer(), { kimaki } = f.demo, may = String((1n << 10n) | (1n << 11n) | (1n << 16n) | (1n << 38n))
  try {
    await works(true)
    await rewriteState(guest, (s) => ({ ...s, guest: true, channels: [], features: ['guests-v1'], frames: [{ id: kimaki.id, guild_id: kimaki.guildId, type: 0, name: 'kimaki' }],
      threads: s.threads.filter((t) => t.id === pier).map((t) => ({ ...t, permissions: may })), guilds: s.guilds.map((g) => ({ ...g, permissions: '0' })) }))
    await guest.goto(`${f.origin}/#/c/${pier}`)
    await read(guest, 'All lit.')
    await none(guest, 'a guest')
  } finally { await works(false); await guest.context().close() }
}, 90_000)

test.skipIf(!behaviour)('what is not known is no row, what cannot be compacted no question, and a long name is cut at its end', async () => {
  const p = await computer()
  try {
    await open(p, fresh, 'lamps.md')
    await bar(p, 'More').click()
    expect((await groups(p))[0]).toEqual(['Model Claude Opus 5.6 ›', 'Reasoning High ›'])
    await p.keyboard.press('Escape')
    await menu(p).waitFor({ state: 'detached' })
  } finally { await p.context().close() }
  const q = await computer()
  try {
    await rewriteState(q, (s) => ({ ...s, commands: s.commands.filter((c) => c.name !== 'compact'), ...('guildCommands' in s && s.guildCommands && { guildCommands: Object.fromEntries(Object.entries(s.guildCommands).map(([id, list]) => [id, list.filter((c) => c.name !== 'compact')])) }) }))
    await open(q, long, 'Nearly there.')
    await bar(q, 'More').click()
    const [first] = await groups(q)
    expect(first![2]).toBe('Context 91% used')
    const context = item(q, 'Context')
    // It is there to be read: no fainter than the others, not lit under the pointer, and its value where theirs are.
    await context.hover({ force: true })
    expect(await context.evaluate((el) => { const s = getComputedStyle(el); return [s.opacity, s.backgroundColor] })).toEqual(['1', 'rgba(0, 0, 0, 0)'])
    const values = await menu(q).locator('.sheet-value').evaluateAll((all) => all.map((el) => ({ right: Math.round(el.getBoundingClientRect().right), cut: el.scrollWidth > el.clientWidth })))
    expect(new Set(values.map((v) => v.right)).size).toBe(1)
    expect(values.map((v) => v.cut)).toEqual([true, false, false])
    expect((await menu(q).boundingBox())!.width).toBeLessThanOrEqual(280)
  } finally { await q.context().close() }
}, 90_000)

const inkOf = (words: Locator) => words.evaluate((el) => getComputedStyle(el).color)

test.skipIf(!behaviour)('how full a context is has one colour on the phone and in the menu, by how full it is; its words keep theirs', async () => {
  const full = await f.demo.kimaki.threads.create({ name: 'The last lamp' })
  await full.send('-# *using anthropic/claude-opus-5-6 high ⋅ build*')
  await full.send('No more room.\n-# *harbour ⋅ main ⋅ 52m 8s ⋅ 100% ⋅ claude-opus-5-6#high ⋅ build*')
  await waitFor(() => f.hub.sessions.summaryOf(full.id)?.machine)
  for (const theme of [{}, { theme: 'light' }] as Array<Record<string, string>>) {
    const p = await f.page('phone', theme, { touch: true }), seen: Array<[number | 'white' | 'accent', boolean]> = []
    try {
      for (const id of [pier, long, full.id]) {
        await f.go(p, `#/c/${id}`)
        await p.locator('.chat-header .chat-title').tap()
        await row(p, 'Context').waitFor()
        seen.push([await says(row(p, 'Context').locator('.usage-bar')), await inkOf(row(p, 'Context').locator('.agent-value')) === await inkOf(row(p, 'Model').locator('.agent-value'))])
      }
    } finally { await p.context().close() }
    const by = [62, 91, 100].map((percent) => [expect.toSatisfy(about(percent), `the colour of ${percent}%`), true])
    expect(seen).toEqual(by)
    const q = await f.page('desktop', theme), menus: typeof seen = []
    try {
      for (const [id, newest] of [[pier, 'All lit.'], [long, 'Nearly there.'], [full.id, 'No more room.']] as const) {
        await open(q, id, newest)
        await bar(q, 'More').click()
        await item(q, 'Context').waitFor()
        menus.push([await says(item(q, 'Context').locator('.usage-ring')), await inkOf(item(q, 'Context').locator('.sheet-value')) === await inkOf(item(q, 'Model').locator('.sheet-value'))])
        await q.keyboard.press('Escape')
        await menu(q).waitFor({ state: 'detached' })
      }
    } finally { await q.context().close() }
    expect(menus).toEqual(by)
  }
}, 120_000)

test.skipIf(!behaviour)('in a narrow window they stand in More with the Workspace; in a low one the menu scrolls to its last row', async () => {
  const p = await computer({ width: 900, height: 800 })
  try {
    await open(p, pier)
    await bar(p, 'More').click()
    const all = await groups(p)
    expect(all[0]).toEqual(AGENT)
    expect(all.flat()).toContain('Workspace')
    await p.keyboard.press('Escape')
    await menu(p).waitFor({ state: 'detached' })
    await p.setViewportSize({ width: 1200, height: 620 })
    await bar(p, 'More').focus()
    await p.keyboard.press('Enter')
    await expect.poll(() => p.evaluate(() => document.activeElement!.textContent)).toMatch(/^Model/)
    const box = (await menu(p).boundingBox())!
    expect([box.y >= 0, box.y + box.height <= 620]).toEqual([true, true])
    expect(await menu(p).evaluate((el) => [el.scrollHeight > el.clientHeight, getComputedStyle(el).overflowY !== 'hidden'])).toEqual([true, true])
    await p.keyboard.press('ArrowUp')
    const last = (await item(p, 'Leave Thread').boundingBox())!
    expect(last.y + last.height).toBeLessThanOrEqual(box.y + box.height)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('an iPad: a thread beside its channel has them in its menu, and the page of a thread keeps its agent for its first tab', async () => {
  const p = await f.page({ width: 1376, height: 1032 }, {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${plain}`)
    await p.locator('.app > .chat .thread-card', { hasText: 'Pier' }).first().tap()
    await read(p, 'All lit.', '.split-panel')
    await p.locator('.split-panel').getByRole('button', { name: 'More', exact: true }).tap()
    expect((await groups(p))[0]).toEqual(AGENT)
    await p.keyboard.press('Escape')
    await menu(p).waitFor({ state: 'detached' })
    await f.go(p, `#/c/${pier}`)
    await p.locator('.chat-header .chat-title').tap()
    await row(p, 'Context').waitFor()
    await p.getByRole('button', { name: 'More options' }).tap()
    expect((await groups(p)).flat().filter((name) => /^(Model|Reasoning|Context|Wake|Stop the Run)/.test(name))).toEqual([])
  } finally { await p.context().close() }
}, 60_000)
