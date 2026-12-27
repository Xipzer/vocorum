// A thread's agent has an area of its own: on a computer a button and a column beside the chat, on a phone the first tab of
// the thread's page. Its members stand apart, in theirs.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { heardText, seenText, shownText, shownTexts, waitFor } from './helpers.ts'

let f: Fold, pier = '', mill = '', plain = ''
const ran: string[] = []
beforeAll(async () => {
  if (!ready || !behaviour) return
  f = await startFold()
  const { kimaki } = f.demo
  const kept = [...(await kimaki.guild.commands.fetch()).values()].map((c) => c.toJSON() as { name: string; description: string })
  await kimaki.guild.commands.set([...kept, { name: 'compact', description: 'Compact the session context' }])
  kimaki.client.on('interactionCreate', (i) => { if (i.isChatInputCommand() && i.commandName === 'compact') ran.push(i.channelId) })
  const a = await kimaki.threads.create({ name: 'Pier' }), b = await kimaki.threads.create({ name: 'The old mill at the far end of the harbour' })
  pier = a.id; mill = b.id
  await b.send('-# *harbour ⋅ main ⋅ 12s ⋅ 4% ⋅ claude-opus-5-6#high ⋅ build*')
  await a.send(`The lamps are done, <#${b.id}> has the rest.`)
  await a.send('All lit.\n-# *harbour ⋅ main ⋅ 3m 11s ⋅ 62% ⋅ claude-opus-5-6#high ⋅ build*')
  for (const id of [pier, mill]) await waitFor(() => f.hub.sessions.summaryOf(id)?.machine)
  for (const n of [1, 2, 3, 4]) {
    const r = await fetch(`${f.hub.localUrl}/hub/workspace/${pier}/items/plan-${n}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': `Plan ${n}` }, body: `<!doctype html><title>Plan ${n}</title><h1>Plan ${n}</h1>` })
    expect(r.ok).toBe(true)
  }
  plain = kimaki.id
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
    await expect.poll(() => ran).toEqual([pier])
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

test.skipIf(!behaviour)('a computer: the agent has its own button and column, each row on one line; pressed over, only what is in the column changes', async () => {
  const p = await f.page('desktop')
  const button = (name: string) => p.locator('.chat-actions').getByRole('button', { name, exact: true })
  const pressed = async () => [await button('Members').getAttribute('aria-pressed'), await button('Agent').count() ? await button('Agent').getAttribute('aria-pressed') : 'none']
  const agent = p.locator('.agent-panel[data-column]:not([data-leaves])'), members = p.locator('.members-panel[data-column]:not([data-leaves])')
  const boxes = () => p.evaluate(() => ['.app > .chat', '.app > .side-panel'].map((s) => { const r = document.querySelector(s)!.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round) }))
  try {
    await f.go(p, `#/c/${pier}`)
    // Its place: what is the agent's stands together, after what is Discord's.
    expect(await p.locator('.chat-actions .icon-button').evaluateAll((all) => all.filter((el) => el.getClientRects().length).map((el) => el.getAttribute('aria-label')))).toEqual(expect.arrayContaining(['Pinned Messages', 'Members', 'Agent']))
    const order = await p.locator('.chat-actions .icon-button').evaluateAll((all) => all.map((el) => (el.getAttribute('aria-label') ?? '').replace(/:.*/, '')))
    expect(order.slice(order.indexOf('Pinned Messages')).slice(0, 4)).toEqual(['Pinned Messages', 'Members', 'Agent', 'Workspace'])
    await button('Agent').click()
    await row(p, 'The old mill').waitFor()
    await row(p, 'Context').waitFor()
    expect(await agent.getAttribute('aria-label')).toBe('Agent')
    expect(await agent.locator('.member').count()).toBe(0)
    const at = await row(p, 'Context').evaluate((el) => ['.agent-name', '.agent-value', '.button'].map((s) => { const r = el.querySelector(s)!.getBoundingClientRect(); return (r.top + r.bottom) / 2 }))
    expect(Math.max(...at) - Math.min(...at)).toBeLessThan(2)
    expect(await cards(p).locator('.agent-value').evaluateAll((all) => all.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent))).toEqual([])
    // Pressed over to the members and back: the chat and the column stand still.
    await p.waitForTimeout(400)
    const stood = await boxes()
    await button('Members').click()
    await members.waitFor()
    expect([await boxes(), await pressed(), await p.locator('.agent-card').count()]).toEqual([stood, ['true', 'false'], 0])
    await members.locator('.panel-section', { hasText: /^(Online|Offline|Thread members)/ }).first().waitFor()
    await button('Agent').click()
    await agent.waitFor()
    expect([await boxes(), await pressed()]).toEqual([stood, ['false', 'true']])
    // The column stays beside the thread it opens.
    await row(p, 'The old mill').click()
    await expect.poll(() => p.evaluate(() => location.hash)).toBe(`#/c/${mill}`)
    await agent.waitFor()
    // A chat without an agent has its members there, and no such button; back in a thread it is the agent again.
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, plain)
    await members.locator('.panel-section', { hasText: 'Online —' }).waitFor()
    expect([await pressed(), await p.locator('.agent-panel').count()]).toEqual([['true', 'none'], 0])
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, pier)
    await agent.waitFor()
    expect([await boxes(), await pressed()]).toEqual([stood, ['false', 'true']])
    // What is there is closed by the button that is pressed, and by the members' key where they are what is there.
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, plain)
    await members.waitFor()
    await button('Members').click()
    await members.waitFor({ state: 'detached' })
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, pier)
    await button('Agent').click()
    await agent.waitFor()
    await button('Agent').click()
    await agent.waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('in a narrow window the button is in More, with the Workspace', async () => {
  const p = await f.page({ width: 900, height: 800 })
  try {
    await f.go(p, `#/c/${pier}`)
    await p.locator('.chat-actions').getByRole('button', { name: 'More', exact: true }).click()
    const items = p.locator('.sheet-item')
    await items.filter({ hasText: 'Workspace' }).waitFor()
    expect(await p.locator('.chat-actions').getByRole('button', { name: 'Agent', exact: true }).isVisible()).toBe(false)
    await items.filter({ hasText: /^Agent$/ }).click()
    await row(p, 'Context').waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('before the sessions are read its button stands there already: nothing moves in the bar as they come', async () => {
  const p = await f.page('desktop')
  try {
    let on = () => {}
    const held = new Promise<void>((done) => { on = done })
    await p.route('**/client/overview*', async (route) => { await held; await route.continue() })
    await f.go(p, `#/c/${pier}`)
    const bar = () => p.locator('.chat-actions .icon-button').evaluateAll((all) => all.map((el) => Math.round(el.getBoundingClientRect().left)))
    await p.locator('.chat-actions').getByRole('button', { name: 'Agent', exact: true }).waitFor()
    const before = await bar(), read = p.waitForResponse('**/client/overview*')
    on()
    await read
    await p.waitForTimeout(500)
    expect(await bar()).toEqual(before)
  } finally { await p.context().close() }
}, 60_000)
