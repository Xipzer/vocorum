// What a thread's page opens on: its agent, in place of a list with one bot in it. The same cards stand over the
// member list in a computer's column.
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
    expect(await shownTexts(p.getByRole('tab'))).toEqual(['Agent', 'Media', 'Pins', 'Links', 'Files'])
    expect(await p.locator('.agent-now').innerText()).toMatch(/^Idle\s+Last run 3m 11s, ended \d/)
    expect(await row(p, 'Context').innerText()).toContain('62% used')
    expect(await p.getByRole('meter', { name: 'Context in use' }).getAttribute('aria-valuenow')).toBe('62')
    await row(p, 'The old mill').waitFor()
    await row(p, 'All 4').waitFor()
    expect((await shownTexts(cards(p).locator('.panel-section'))).map((s) => s.replace(/\s*\d+$/, ''))).toEqual(['Works with', 'Its pages', 'Members —'])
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
    await expect.poll(async () => (await shownTexts(p.locator('.agent-now .agent-words > *'))).join(' | ')).toMatch(/^Asleep until .+ \| The paint has to dry$/)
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

test.skipIf(!behaviour)('a computer: the agent stands over the members in their column, each row on one line; a channel has its members as before', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${pier}`)
    if (!await p.locator('.members-panel').count()) await p.getByRole('button', { name: 'Members', exact: true }).click()
    await row(p, 'The old mill').waitFor()
    await row(p, 'Context').waitFor()
    const at = await row(p, 'Context').evaluate((el) => ['.agent-name', '.agent-value', '.button'].map((s) => { const r = el.querySelector(s)!.getBoundingClientRect(); return (r.top + r.bottom) / 2 }))
    expect(Math.max(...at) - Math.min(...at)).toBeLessThan(2)
    expect(await cards(p).locator('.agent-value').evaluateAll((all) => all.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent))).toEqual([])
    // The column stays beside the thread it opens.
    await row(p, 'The old mill').click()
    await expect.poll(() => p.evaluate(() => location.hash)).toBe(`#/c/${mill}`)
    await f.go(p, `#/c/${plain}`)
    if (!await p.locator('.members-panel').count()) await p.getByRole('button', { name: 'Members', exact: true }).click()
    await p.locator('.member').first().waitFor()
    expect(await p.locator('.agent-card').count()).toBe(0)
    await p.locator('.panel-section', { hasText: 'Online —' }).waitFor()
  } finally { await p.context().close() }
}, 90_000)
