// Move from Discord without a Kimaki there, on desktop and phone (web/src/FromDiscord.tsx): the bot's token, the server that
// comes by itself, what went wrong in the place where it did, and what the list says once the sheet is shut. The hub's half
// is tests/discord-bring.test.ts.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startEmptyFold, stepsOpen } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Awaited<ReturnType<typeof startEmptyFold>>, home: string
beforeAll(async () => {
  if (!ready) return
  f = await startEmptyFold()
  home = (await f.hub.twin.prisma.channel.findFirstOrThrow({ where: { name: 'general', type: 0 } })).id
  await stepsOpen(f)
  f.hub.sessions.computers = async () => ({ agent: 'connected', states: { 'studio-pc': 'connected' } })
  f.hub.sessions.machines = async () => [{ name: 'studio-pc', online: true, waiting: 0, running: 0, failed: 0 }] as never
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const G = { id: '900000000000000001', name: 'Garden Club', icon: null, channels: 12, people: 14, written: true, closed: [] as string[], state: 'found' }
type Say = Record<string, unknown> & { servers: Array<Record<string, unknown>> }
const TOKEN: Say = { offered: true, agent: 'studio-pc', stage: 'token', link: null, failed: null, servers: [] }
const EMPTY: Say = { ...TOKEN, stage: 'server', link: 'https://discord.com/oauth2/authorize?client_id=1' }
const has = (server: object): Say => ({ ...EMPTY, stage: 'ready', servers: [{ ...G, ...server }] })
const NOT_ONE = 'This is not the token. Press Reset Token, then Copy.'

async function hub(p: Page, now: { say: Say }) {
  const asked: string[] = []
  await p.route(/\/client\/setup\/bring(\/\d+)?$/, async (r) => {
    const method = r.request().method(), body = r.request().postData() ?? ''
    if (method !== 'GET') asked.push(`${method} ${new URL(r.request().url()).pathname.split('/').pop()}`)
    if (method === 'POST' && body.includes('wrong')) return r.fulfill({ status: 400, json: { error: NOT_ONE } })
    if (method === 'POST') now.say = body.includes('token') ? EMPTY : has({ state: 'reading', read: 5, of: 12 })
    if (method === 'DELETE') now.say = TOKEN
    await r.fulfill({ json: now.say })
  })
  await p.route('**/client/setup/health*', (r) => r.fulfill({ json: { checked_at: Date.now(), servers_checked_at: null, rows: [{ id: 'hub', group: 'hub', state: 'done', title: 'Hub running', line: 'Answers in 18 ms.' }] } }))
  await rewriteState(p, (s) => ({ ...s, features: [...(s.features ?? []).filter((x: string) => x !== 'discord-move'), 'discord-bring'], first_steps: true, agent: 'connected', machines: ['studio-pc'], general_agent: { channel_id: home, machine: 'studio-pc' }, local_machine: undefined }))
  return asked
}
const paste = (p: Page, text: string) => p.getByLabel('Bot token').evaluate((el, words) => {
  const field = el as HTMLInputElement
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, words)
  field.dispatchEvent(new Event('input', { bubbles: true }))
}, text)
const shot = async (p: Page, name: string) => { if (process.env['BRING_SHOTS']) { await p.waitForTimeout(400); await p.screenshot({ path: `${process.env['BRING_SHOTS']}/${name}.png` }) } }

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!behaviour)(`${size}: a token, a server that comes by itself, and its history`, async () => {
    const p = await f.page(size), now = { say: TOKEN }
    try {
      const asked = await hub(p, now)
      await f.go(p, `#/c/${home}`)
      const step = p.locator('.welcome-step', { hasText: 'Move from Discord' }), sheet = p.locator('.bring-sheet')
      await step.click()
      await sheet.getByRole('link', { name: 'Open Discord' }).waitFor()
      expect(await sheet.getByLabel('Bot token').getAttribute('type')).toBe('password')
      await shot(p, `${size}-1-token`)
      // A wrong one: said beneath the field, which goes on taking the next.
      await paste(p, 'wrong'.repeat(8))
      await expect.poll(() => sheet.getByRole('alert').textContent()).toBe(NOT_ONE)
      await shot(p, `${size}-2-wrong`)
      // Two-factor takes its time: shut and opened again it still asks.
      await sheet.getByRole('button', { name: 'Cancel' }).click()
      await sheet.waitFor({ state: 'detached' })
      await step.click()
      await paste(p, 'a'.repeat(70))
      const link = sheet.getByRole('link', { name: 'Choose your server' })
      await link.waitFor()
      expect(await link.getAttribute('href')).toBe(EMPTY['link'])
      expect(asked).toEqual(['POST bring', 'POST bring'])
      await shot(p, `${size}-3-server`)
      // Pasted the wrong one: its token goes, and the first step is there again.
      await sheet.getByRole('button', { name: 'Use another bot' }).click()
      await sheet.getByRole('link', { name: 'Open Discord' }).waitFor()
      expect(asked.pop()).toBe('DELETE bring')
      await paste(p, 'a'.repeat(70))
      await link.waitFor()
      expect(asked.pop()).toBe('POST bring')

      now.say = has({ closed: ['money'] })
      const row = sheet.locator('.bring-server')
      await expect.poll(() => row.innerText(), { timeout: 10_000 }).toMatch(/Garden Club\s+12 channels · 14 people\s+Bring it over\s+The bot may not see #money\. It stays on Discord\./)
      await shot(p, `${size}-4-found`)
      await row.getByRole('button', { name: 'Bring it over' }).click()
      await expect.poll(() => row.getByRole('status').textContent()).toBe('5 of 12 channels')
      expect(asked.at(-1)).toBe(`POST ${G.id}`)
      await shot(p, `${size}-5-reading`)
      // Shut, it goes on, and the list tells.
      await sheet.getByRole('button', { name: 'Done' }).click()
      await sheet.waitFor({ state: 'detached' })
      await expect.poll(() => step.innerText()).toMatch(/Garden Club.*: 5 of 12 channels/)
      now.say = has({ state: 'here', closed: ['money'] })
      await step.click()
      await expect.poll(() => row.getByRole('status').textContent(), { timeout: 10_000 }).toBe('Here, with 11 channels')
      expect(await row.innerText()).toContain('13 people came along as names. Invite them')
      await shot(p, `${size}-6-here`)
      // A bad line for a minute: it is said there, not in the hub's log alone.
      now.say = has({ state: 'here', people: 1, lacks: { messages: 0, files: 3, refused: 1 } })
      await expect.poll(() => row.innerText(), { timeout: 70_000, interval: 1_000 }).toMatch(/Here, with 12 channels\s+Try again\s+3 files did not come over\./)
      await shot(p, `${size}-9-lacks`)
      await row.getByRole('button', { name: 'Try again' }).click()
      await expect.poll(() => asked.at(-1)).toBe(`POST ${G.id}`)
      now.say = has({ state: 'here', people: 1, lacks: { messages: 0, files: 0, refused: 1 } })
      await expect.poll(() => row.innerText(), { timeout: 10_000 }).toContain('Discord did not give 1 file.')
      expect(await row.getByRole('button').count()).toBe(0)
      await shot(p, `${size}-10-refused`)
    } finally { await p.context().close() }
  }, 120_000)

  test.skipIf(!behaviour)(`${size}: what stands in the way is said where it is, with the step back`, async () => {
    const p = await f.page(size), now = { say: has({ channels: 2, closed: ['general', 'shed'] }) }
    try {
      await hub(p, now)
      await f.go(p, `#/c/${home}`)
      await p.locator('.welcome-step', { hasText: 'Move from Discord' }).click()
      const row = p.locator('.bring-server')
      await expect.poll(() => row.innerText()).toContain('The bot may not read anything there. Add it again')
      expect(await row.getByRole('button').count()).toBe(0)
      await shot(p, `${size}-7-shut`)
      await p.getByRole('button', { name: 'Cancel' }).click()
      now.say = has({ state: 'stopped', read: 5, of: 12 })
      await p.reload()
      await expect.poll(() => p.locator('.welcome-step', { hasText: 'Move from Discord' }).innerText()).toMatch(/stopped half-way/)
      await p.locator('.welcome-step', { hasText: 'Move from Discord' }).click()
      await row.getByRole('button', { name: 'Go on' }).waitFor()
      await shot(p, `${size}-8-stopped`)
      // Taken back on Discord before anything came over: the token again.
      now.say = { ...TOKEN, failed: 'Discord does not know this token. Press Reset Token again.' }
      await expect.poll(() => p.reload().then(() => p.locator('.welcome-step', { hasText: 'Move from Discord' }).innerText())).toContain('Bring your server over')
      await p.locator('.welcome-step', { hasText: 'Move from Discord' }).click()
      await expect.poll(() => p.getByRole('alert').first().textContent()).toContain('Discord does not know this token.')
    } finally { await p.context().close() }
  }, 120_000)
}

test.skipIf(!behaviour)('a window opened while the first agent is still being set up stays when that agent is there', async () => {
  const p = await f.page('desktop'), now = { say: TOKEN }
  // As the hub says it: its agent first, then where it answers.
  let agent = 'setup', known = false
  try {
    await hub(p, now)
    await rewriteState(p, (s) => ({ ...s, features: [...(s.features ?? []).filter((x: string) => x !== 'discord-move'), 'discord-bring'], first_steps: true, agent, machines: known ? ['studio-pc'] : [], general_agent: known ? { channel_id: home, machine: 'studio-pc' } : null }) as never)
    await f.go(p, `#/c/${home}`)
    await p.locator('.welcome-step', { hasText: 'Move from Discord' }).click()
    const field = p.getByLabel('Bot token')
    await field.fill('half')
    await field.evaluate((el) => { (window as never as { field: Element }).field = el })
    const same = () => p.evaluate(() => (window as never as { field: Element }).field.isConnected && (window as never as { field: HTMLInputElement }).field.value)
    agent = 'connected'
    f.hub.events.send('HOME_AGENT', { agent }, { guildId: f.hub.options.config.guildId })
    await p.getByText('Connect an agent').waitFor({ state: 'detached' })
    expect(await same()).toBe('half')
    known = true
    f.hub.events.send('GENERAL_AGENT_CHANGED', {}, { hubOwner: true })
    await p.locator('.welcome-step', { hasText: 'Everything it can do' }).waitFor({ state: 'attached' })
    expect(await same()).toBe('half')
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('his agent gets the task in one press, only where one is there; Setup and health has it too, and lets go of the bot', async () => {
  const p = await f.page('desktop'), now = { say: TOKEN }
  try {
    const asked = await hub(p, now)
    await f.go(p, `#/c/${home}`)
    const step = p.locator('.welcome-step', { hasText: 'Move from Discord' })
    await step.click()
    await p.getByRole('link', { name: 'Open Discord' }).waitFor()
    now.say = has({ state: 'here' })
    await p.keyboard.press('Escape')
    await p.getByRole('button', { name: 'Settings', exact: true }).click()
    await p.getByRole('button', { name: 'User settings' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Setup and health$/ }).click()
    const row = p.locator(`[data-check="discord-server ${G.id}"]`)
    // Nothing to see to: it is among the fine ones.
    await p.getByRole('button', { name: /\d fine$/ }).click()
    await row.waitFor()
    await shot(p, 'desktop-9-health')
    await row.getByRole('button', { name: 'Done with Discord' }).click()
    await p.getByRole('button', { name: 'Done', exact: true }).click()
    await expect.poll(() => asked).toEqual(['DELETE bring'])
    // Another computer's agent has not the hub's files, so there it is not offered.
    const sheet = p.locator('.bring-sheet'), agent = sheet.getByRole('button', { name: 'Let your agent do it' })
    now.say = { ...TOKEN, agent: null }
    await f.go(p, `#/c/${home}`)
    await p.reload()
    await step.click()
    await sheet.getByRole('link', { name: 'Open Discord' }).waitFor()
    expect(await agent.count()).toBe(0)
    now.say = TOKEN
    await p.reload()
    await step.click()
    await agent.click()
    await sheet.waitFor({ state: 'detached' })
    await expect.poll(() => f.hub.twin.prisma.message.count({ where: { channelId: home, content: { startsWith: 'Move my Discord history into my Vocorum hub.' } } })).toBe(1)
  } finally { await p.context().close() }
}, 150_000)

test.skipIf(!behaviour)('the numbers of its steps, and a server without a picture, stand out in every theme', async () => {
  for (const theme of ['dark', 'light', 'ash', 'onyx', 'vocorum']) {
    const p = await f.page('phone', { theme }), now = { say: TOKEN }
    try {
      await hub(p, now)
      await f.go(p, `#/c/${home}`)
      await p.locator('.welcome-step', { hasText: 'Move from Discord' }).click()
      const ground = (of: string) => p.locator(of).first().evaluate((el) => getComputedStyle(el).backgroundColor)
      await p.locator('.bring-n').first().waitFor()
      const sheet = await ground('.bring-sheet')
      expect(await ground('.bring-n'), theme).not.toBe(sheet)
      await paste(p, 'a'.repeat(70))
      // Its answer to the token, or that comes after what is said next.
      await p.getByRole('link', { name: 'Choose your server' }).waitFor()
      now.say = has({})
      await p.locator('.move-server-icon').waitFor()
      expect(await ground('.move-server-icon'), theme).not.toBe(sheet)
    } finally { await p.context().close() }
  }
}, 120_000)
