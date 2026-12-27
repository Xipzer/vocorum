// "Give to my agent…" (R199): from a thread's menu he points one of his agents at that thread: the row, and Send. What
// goes out is an ordinary message to the agent he chose, with the thread named in it; Undo takes it back before it leaves.
import { ChannelType, Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import type { Locator, Page, Route } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, ready, startFold, still, type Fold, type Size } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'
import { snowflake } from '../src/config.ts'

const check = test.skipIf(!ready)
let f: Fold, other: { id: string }, twin: { id: string }, talk: { id: string }
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  // Two with one name in one channel, both with an agent; and one where nobody but people wrote.
  for (const into of ['other', 'twin'] as const) {
    const t = await f.demo.website.threads.create({ name: 'Website redesign' })
    await t.send('The new page is ready.\n*website ⋅ main ⋅ 2m 10s ⋅ 12% ⋅ claude-opus-5*')
    if (into === 'other') other = t; else twin = t
  }
  talk = await (f.demo.thread.guild.channels.cache.find((c) => c.name === 'general') as TextChannel).threads.create({ name: 'Only people' })
  const guild = f.demo.thread.guild
  const kept = [...(await guild.commands.fetch()).values()].filter((c) => c.name !== 'model').map((c) => ({ name: c.name, description: c.description, options: c.options as never }))
  await guild.commands.set([...kept, { name: 'model', description: 'The model', options: [{ name: 'model', description: 'Which', type: 3 }] }])
}, 120_000)
afterAll(async () => { await f?.stop() })

const GIVE = 'Give to My Agent…'
const READY = 'Read it and tell me in short where it stands and what matters for us here.'
async function open(size: Size, at: string, touch = size !== 'desktop') {
  const p = await f.page(size, { theme: process.env['FOLD_LIGHT'] ? 'light' : 'vocorum' }, touch ? { touch: true, ios: true } : {})
  const sent: Array<{ to: string; content: string }> = []
  await p.route('**/channels/*/messages', async (r) => {
    if (r.request().method() === 'POST') sent.push({ to: new URL(r.request().url()).pathname.split('/').at(-2)!, content: r.request().postDataJSON().content })
    await r.continue()
  })
  await f.go(p, at)
  const card = p.getByRole('dialog', { name: 'Give to my agent' })
  return { p, sent, card, words: card.getByRole('textbox', { name: 'What should it do?' }), go: card.getByRole('button', { name: 'Send' }), rows: card.getByRole('option') }
}
const row = (p: Page, id: string) => p.locator(`.sidebar [data-nav="${id}"]`).first()
const text = (l: Locator) => l.innerText().then((t) => t.split('\n').map((x) => x.trim()).filter(Boolean))
const wrote = async (p: Page, sent: unknown[]) => {
  await p.locator('.composer textarea').fill('Make the button round.')
  await p.keyboard.press('Enter')
  await expect.poll(() => sent.length).toBe(1)
}

check('on a computer the usual case is the row and Send: the agent he wrote to last, words that stand ready; then where it went', async () => {
  const { p, sent, card, words, go, rows } = await open('desktop', `#/c/${other.id}`)
  await wrote(p, sent)
  await row(p, f.demo.thread.id).click({ button: 'right' })
  await still(p, 'give-menu-desktop')
  await p.getByRole('menuitem', { name: GIVE }).click()
  await card.waitFor()
  await card.locator('.give-head', { hasText: f.demo.thread.name }).waitFor()
  expect(await text(card.locator('[aria-selected=true]'))).toEqual(expect.arrayContaining(['Website redesign', expect.stringMatching(/^#website · Workstation · (idle|running) · .*\d/)]))
  expect(await rows.first().getAttribute('aria-selected')).toBe('true')
  expect(await words.inputValue()).toBe(READY)
  expect(await words.evaluate((el) => el === document.activeElement)).toBe(true)
  await still(p, 'give-card-desktop')
  await go.click()
  await card.waitFor({ state: 'detached' })
  // Held for Undo: nothing has gone out yet, and he is told where it goes.
  await p.getByText('Sending to Website redesign').waitFor()
  expect(sent.length).toBe(1)
  await still(p, 'give-sending-desktop')
  await p.getByText('Sent to Website redesign.').waitFor({ timeout: 15_000 })
  expect(sent.at(-1)).toEqual({ to: other.id, content: `Look at <#${f.demo.thread.id}>.\n${READY}` })
  await p.context().close()
}, 60_000)

for (const [how, answer, said] of [
  ['refused by the hub is told as not sent', (r: Route) => r.fulfill({ status: 403, json: { message: 'Missing Permissions', code: 50013 } }), /^Not sent to .+\. You don.t have permission/],
  ['that met no hub is told as waiting', (r: Route) => r.abort('internetdisconnected'), /^Waiting to send to .+\./],
] as const) check(`one ${how}, and never as sent`, async () => {
  const { p, sent, card, go } = await open('desktop', `#/c/${other.id}`)
  try {
    await wrote(p, sent)
    await p.evaluate(() => { const heard: string[] = []; Object.assign(window, { heard }); new MutationObserver(() => { for (const el of document.querySelectorAll('.snackbar, .said-head')) heard.push(el.textContent ?? '') }).observe(document, { subtree: true, childList: true, characterData: true }) })
    await row(p, f.demo.thread.id).click({ button: 'right' })
    await p.getByRole('menuitem', { name: GIVE }).click()
    await card.waitFor()
    await p.route('**/channels/*/messages', (r) => (r.request().method() === 'POST' ? answer(r) : r.fallback()))
    await go.click()
    await p.getByText(said).first().waitFor({ timeout: 15_000 })
    expect(await p.evaluate(() => (window as unknown as { heard: string[] }).heard.filter((t) => /^Sent to/.test(t)))).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

check('Undo sends nothing and keeps his words; Open sends it at once and goes there', async () => {
  const { p, sent, card, words, go } = await open('desktop', `#/c/${f.demo.thread.id}`)
  const start = async () => { await row(p, f.demo.thread.id).click({ button: 'right' }); await p.getByRole('menuitem', { name: GIVE }).click(); await card.waitFor() }
  await start()
  await card.getByRole('textbox', { name: 'Search agents' }).fill('redesign')
  await p.keyboard.press('Enter')
  await words.fill('Use the same footer.')
  await go.click()
  await p.locator('.snackbar').getByRole('button', { name: 'Undo' }).click()
  await p.getByText('Not sent.').waitFor()
  await p.waitForTimeout(5500)
  expect(sent).toEqual([])
  await start()
  expect(await words.inputValue()).toBe('Use the same footer.')
  await go.click()
  await p.locator('.snackbar').getByRole('button', { name: 'Open' }).click()
  await expect.poll(() => sent.map((s) => s.content)).toEqual([`Look at <#${f.demo.thread.id}>.\nUse the same footer.`])
  // On a computer it opens beside the chat he is in.
  await p.locator('.side-panel .message', { hasText: 'Use the same footer.' }).waitFor()
  // Sent, they are done with: the next card has the ready ones again.
  await start()
  expect(await words.inputValue()).toBe(READY)
  await p.context().close()
}, 60_000)

check('words he typed and did not send are there again; an app put away sends what is held', async () => {
  const { p, sent, card, words, go } = await open('desktop', `#/c/${other.id}`)
  await wrote(p, sent)
  const start = async () => { await row(p, f.demo.thread.id).click({ button: 'right' }); await p.getByRole('menuitem', { name: GIVE }).click(); await card.waitFor() }
  await start()
  await words.fill('Compare the two.')
  await p.keyboard.press('Escape')
  await card.waitFor({ state: 'detached' })
  await start()
  expect(await words.inputValue()).toBe('Compare the two.')
  await go.click()
  await p.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')) })
  await expect.poll(() => sent.at(-1)?.content, { timeout: 4000 }).toBe(`Look at <#${f.demo.thread.id}>.\nCompare the two.`)
  await p.context().close()
}, 60_000)

check('a second window that opens within the five seconds sends nothing of it: one message, and Undo is the last word', async () => {
  const { p, sent, card, words, go } = await open('desktop', `#/c/${other.id}`)
  await wrote(p, sent)
  const posts: string[] = []
  await p.context().route('**/channels/*/messages', async (r) => { if (r.request().method() === 'POST') posts.push(r.request().postDataJSON().content); await r.fallback() })
  const start = async () => { await row(p, f.demo.thread.id).click({ button: 'right' }); await p.getByRole('menuitem', { name: GIVE }).click(); await card.waitFor() }
  const second = async () => { const q = await p.context().newPage(); await f.go(q, `#/c/${f.demo.thread.id}`); await q.locator('.composer textarea').waitFor(); return q }
  const there = async (line: string) => (await f.hub.twin.prisma.message.findMany({ where: { channelId: other.id } })).filter((m) => m.content.includes(line)).length
  await start()
  await words.fill('Only once, please.')
  await go.click()
  await p.locator('.snackbar').getByRole('button', { name: 'Undo' }).waitFor()
  const q = await second()
  expect(await there('Only once, please.')).toBe(0)
  await expect.poll(() => there('Only once, please.'), { timeout: 15_000 }).toBe(1)
  await q.waitForTimeout(3000)
  expect(await there('Only once, please.')).toBe(1)
  await q.close()
  await start()
  await words.fill('Taken back.')
  await go.click()
  const r = await second()
  await p.locator('.snackbar').getByRole('button', { name: 'Undo' }).click()
  await p.getByText('Not sent.').waitFor()
  await r.waitForTimeout(7000)
  expect(await there('Taken back.')).toBe(0)
  expect(posts.some((c) => c.includes('Taken back.'))).toBe(false)
  await p.context().close()
}, 60_000)

check('the window ended before it went: the next one sends it, once its time is over', async () => {
  const { p, sent, card, words, go } = await open('desktop', `#/c/${other.id}`)
  await wrote(p, sent)
  await row(p, f.demo.thread.id).click({ button: 'right' })
  await p.getByRole('menuitem', { name: GIVE }).click()
  await card.waitFor()
  await words.fill('Goes all the same.')
  const context = p.context(), cdp = engine === 'chromium' ? await context.newCDPSession(p) : null
  await go.click()
  await p.locator('.snackbar').getByRole('button', { name: 'Undo' }).waitFor()
  if (cdp) { const ended = p.waitForEvent('crash'); void cdp.send('Page.crash').catch(() => {}); await ended }
  else { await p.evaluate(() => window.addEventListener('pagehide', (e) => e.stopImmediatePropagation(), { capture: true })); await p.close() }
  const q = await context.newPage()
  await f.go(q, `#/c/${other.id}`)
  await q.locator('.message', { hasText: 'Goes all the same.' }).waitFor({ timeout: 20_000 })
  await q.waitForTimeout(1500)
  expect((await f.hub.twin.prisma.message.findMany({ where: { channelId: other.id } })).filter((m) => m.content.includes('Goes all the same.')).length).toBe(1)
  await context.close()
}, 60_000)

check('another account signed in within the five seconds: nothing goes in its name', async () => {
  const { p, sent, card, words, go } = await open('desktop', `#/c/${other.id}`)
  await wrote(p, sent)
  let replaced = false
  await rewriteState(p, (s) => { if (replaced) s.me.id = snowflake(); return s })
  await row(p, f.demo.thread.id).click({ button: 'right' })
  await p.getByRole('menuitem', { name: GIVE }).click()
  await card.waitFor()
  await words.fill('In whose name?')
  await go.click()
  await p.locator('.snackbar').getByRole('button', { name: 'Undo' }).waitFor()
  replaced = true
  f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.thread.guildId })
  await p.waitForTimeout(8000)
  expect(sent.filter((s) => s.content.includes('In whose name?'))).toEqual([])
  await p.context().close()
}, 60_000)

check('with the keyboard alone: Enter on the row, Enter; a held Enter sends nothing', async () => {
  const { p, sent, card, words } = await open('desktop', `#/c/${other.id}`)
  await wrote(p, sent)
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator('.chat-header').getByRole('button', { name: 'More', exact: true }).press('Enter')
  await p.getByRole('menuitem', { name: GIVE }).focus()
  await p.keyboard.down('Enter')
  await card.waitFor()
  for (let i = 0; i < 5; i++) await p.keyboard.down('Enter')
  await p.keyboard.up('Enter')
  expect(await card.isVisible()).toBe(true)
  await expect.poll(() => words.evaluate((el) => el === document.activeElement)).toBe(true)
  await p.keyboard.press('Enter')
  await card.waitFor({ state: 'detached' })
  await expect.poll(() => sent.at(-1), { timeout: 15_000 }).toEqual({ to: other.id, content: `Look at <#${f.demo.thread.id}>.\n${READY}` })
  await p.context().close()
}, 60_000)

check('the way by channel and thread: only what an agent answers in, two of one name told apart, this thread not offered', async () => {
  const { p, card, rows, words } = await open('desktop', `#/c/${f.demo.thread.id}`)
  await row(p, f.demo.thread.id).click({ button: 'right' })
  await p.getByRole('menuitem', { name: GIVE }).click()
  await card.waitFor()
  await rows.filter({ hasText: /^website$/ }).click()
  await still(p, 'give-channel-desktop')
  const all = (await rows.allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
  expect(all[0]).toMatch(/New chat #website/)
  const same = all.filter((t) => t.includes('Website redesign'))
  expect(same.length).toBe(2)
  for (const t of same) expect(t).toMatch(/#website · Workstation · idle · .*\d/)
  await rows.first().click()
  // Back at the beginning, with what he took standing first and chosen; a new chat has no work of its own yet.
  expect((await text(rows.first())).slice(-2)).toEqual(['New chat', '#website · Workstation'])
  expect(await rows.first().getAttribute('aria-selected')).toBe('true')
  expect(await words.inputValue()).toBe('Read it and tell me in short where it stands and what is still open.')
  await card.getByRole('textbox', { name: 'Search agents' }).fill('e')
  const found = await rows.allInnerTexts()
  expect(found.some((t) => t.includes(f.demo.thread.name) || t.includes('Only people'))).toBe(false)
  await p.context().close()
}, 60_000)

for (const [name, size] of [['phone', 'phone'], ['ipad', { width: 1024, height: 768 }]] as const) check(`on ${name === 'phone' ? 'a phone' : 'an iPad'}, by a finger: hold, the row, Send; no keyboard comes up, and everything is a finger high`, async () => {
  const { p, sent, card, words, go, rows } = await open(size, `#/c/${other.id}`)
  await wrote(p, sent)
  if (name === 'phone') await f.go(p, '#/channels')
  await row(p, f.demo.thread.id).dispatchEvent('contextmenu')
  // Among what stands there at once, not under More.
  const give = p.locator('.sheet-layer').getByRole('menuitem', { name: GIVE })
  await give.waitFor()
  await p.waitForTimeout(400)
  await still(p, `give-menu-${name}`)
  await give.tap()
  await card.waitFor()
  await p.waitForTimeout(500)
  expect(await words.evaluate((el) => el === document.activeElement)).toBe(false)
  for (const r of await rows.all()) expect((await r.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  // Send is drawn 32 tall and taken over 44.
  expect(await go.evaluate((b) => [b.getBoundingClientRect().height, parseFloat(getComputedStyle(b, '::before').height)])).toEqual([32, 44])
  await still(p, `give-card-${name}`)
  await words.tap()
  await p.waitForTimeout(200)
  expect(await rows.count()).toBeGreaterThan(0)
  expect(await rows.filter({ visible: true }).count()).toBe(1)
  await still(p, `give-writing-${name}`)
  await go.tap()
  await card.waitFor({ state: 'detached' })
  await p.getByText('Sending to Website redesign').waitFor()
  await p.waitForTimeout(400)
  await still(p, `give-sending-${name}`)
  await expect.poll(() => sent.at(-1), { timeout: 15_000 }).toEqual({ to: other.id, content: `Look at <#${f.demo.thread.id}>.\n${READY}` })
  await p.context().close()
}, 60_000)

for (const size of ['phone', 'desktop'] as const) check(`on a ${size}: as high as what it holds, one line at both sides, and nothing moves on the way in and back out`, async () => {
  const { p, card, rows } = await open(size, size === 'phone' ? '#/channels' : `#/c/${f.demo.thread.id}`)
  if (size === 'phone') await row(p, f.demo.thread.id).dispatchEvent('contextmenu'); else await row(p, f.demo.thread.id).click({ button: 'right' })
  await p.getByRole('menuitem', { name: GIVE }).click()
  await card.waitFor()
  await p.waitForTimeout(600)
  const at = () => card.evaluate((el) => {
    const r = (s: string) => el.querySelector(s)!.getBoundingClientRect(), side = (b: DOMRect) => [Math.round(b.left), Math.round(b.right)]
    const all = [...el.querySelectorAll('.give-row')].map((x) => x.getBoundingClientRect())
    return { sides: [side(r('.forward-search')), side(r('.give-foot')), ...all.map(side)], last: all.at(-1)!.bottom, foot: r('.give-foot').top, top: Math.round(r('.give-head').top) }
  })
  const first = await at()
  expect(new Set(first.sides.map(String)).size).toBe(1)
  // The words stand right under the last row; a list too long for the card goes on behind them.
  expect(first.foot - first.last).toBeLessThanOrEqual(9)
  await rows.filter({ hasText: /^website$/ }).click()
  await card.getByRole('button', { name: /^Back from/ }).waitFor()
  await p.waitForTimeout(400)
  const inside = await at()
  expect(new Set(inside.sides.map(String)).size).toBe(1)
  expect(inside.top).toBeLessThanOrEqual(first.top)
  await card.getByRole('button', { name: /^Back from/ }).click()
  await p.waitForTimeout(400)
  expect((await at()).top).toBe(inside.top)
  await card.getByRole('textbox', { name: 'Search agents' }).fill('zzzz')
  await card.getByText('Nothing matches.').waitFor()
  await p.waitForTimeout(300)
  expect(await card.evaluate((el) => Math.round(el.querySelector('.give-head')!.getBoundingClientRect().top))).toBe(inside.top)
  await p.context().close()
}, 60_000)

check('two servers and two computers: the way by server; an agent that cannot read this thread says so, and can be taken once it can', async () => {
  const garden = await f.hub.store.addGuild('Garden')
  const minted = await f.hub.store.addBot('laptop', [garden.id])
  await f.hub.reload()
  const bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${f.hub.localUrl}/api`, retries: 0 } })
  const on = new Promise((resolve) => bot.once('clientReady', resolve))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await on
  const machines = f.hub.sessions.machines.bind(f.hub.sessions)
  try {
    const guild = await bot.guilds.fetch(garden.id)
    const category = await guild.channels.create({ name: 'laptop', type: ChannelType.GuildCategory })
    const channel = await guild.channels.create({ name: 'shop-api', type: ChannelType.GuildText, parent: category.id })
    const far = await channel.threads.create({ name: 'Login API' })
    await far.send('It is ready.\n*shop-api ⋅ main ⋅ 1m 2s ⋅ 9% ⋅ claude-opus-5*')
    const { p, card, rows } = await open('phone', '#/channels')
    await row(p, f.demo.thread.id).dispatchEvent('contextmenu')
    await p.getByRole('menuitem', { name: GIVE }).tap()
    await card.waitFor()
    await rows.filter({ hasText: 'Garden' }).tap()
    await rows.filter({ hasText: 'shop-api' }).tap()
    const it = rows.filter({ hasText: 'Login API' })
    expect((await text(it)).at(-1)).toBe('Laptop can’t read this thread yet')
    expect(await it.getAttribute('aria-disabled')).toBe('true')
    await p.waitForTimeout(400)
    await still(p, 'give-far-phone')
    await it.tap({ force: true })
    expect(await it.getAttribute('aria-selected')).toBe('false')
    await p.context().close()
    // Its Kimaki says that it can.
    f.hub.sessions.machines = async (...a: Parameters<typeof machines>) => (await machines(...a)).map((m) => ({ ...m, features: ['reads-threads'] }))
    const now = await open('phone', '#/channels')
    await row(now.p, f.demo.thread.id).dispatchEvent('contextmenu')
    await now.p.getByRole('menuitem', { name: GIVE }).tap()
    await now.rows.filter({ hasText: 'Garden' }).tap()
    await now.rows.filter({ hasText: 'shop-api' }).tap()
    await now.rows.filter({ hasText: 'Login API' }).tap()
    expect((await text(now.rows.first())).slice(-2)).toEqual(['Login API', '#shop-api · Laptop · idle'])
    await now.p.waitForTimeout(300)
    await still(now.p, 'give-servers-phone')
    await now.go.tap()
    await expect.poll(() => now.sent.map((x) => x.to), { timeout: 15_000 }).toEqual([far.id])
    await now.p.context().close()
  } finally { f.hub.sessions.machines = machines; await bot.destroy() }
}, 90_000)

check('no such row where no agent is: a thread of people alone', async () => {
  const { p } = await open('desktop', `#/c/${talk.id}`)
  await row(p, talk.id).click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Copy Link' }).waitFor()
  expect(await p.getByRole('menuitem', { name: GIVE }).count()).toBe(0)
  await p.context().close()
}, 60_000)
