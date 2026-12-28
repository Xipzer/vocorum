// A computer that is away, as every place names it: asleep or off, or on with an agent that has stopped, and that one is
// started from where he is. Unknown is offline, as before.
import { Client, GatewayIntentBits } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { AwayAs } from '../src/computer-state.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

const SHOTS = process.env['HUB_SCREENSHOTS']
let f: Fold, away: AwayAs
const seen = Date.parse('2026-01-05T14:02:00')
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  f.hub.computerStates.away = () => away
}, 120_000)
afterAll(async () => { await bot?.destroy(); if (f) await f.stop() })
// A client that was ended once cannot be ended again: each one that comes is a new one.
let bot: Client | undefined
const online = (is: boolean) => expect.poll(async () => (await f.hub.sessions.machines())[0]?.online, { timeout: 20_000 }).toBe(is)
const leaves = async () => { await (bot ?? f.demo.bot).destroy(); await online(false) }
const comes = async () => {
  bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${f.hub.localUrl}/api`, version: '10' } })
  await bot.login(f.demo.credential)
  await online(true)
}
const now = (next: AwayAs) => { away = next; f.hub.sessions.checkMachines() }

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`on a ${size} it says why it is away and since when, and starts what has stopped`, async () => {
  away = { why: 'asleep', since: seen }
  const p = await f.page(size)
  const starts: string[] = []
  try {
    const local = (more: object) => ({ computer: 'workstation', starts: true, needs: null, short: null, gotMb: null, saved: null, ofMb: 190, here: false, machine: 'workstation', state: 'away', byHand: false, general: null, stage: null, old: null, failed: null, ...more })
    await p.route('**/client/setup/machine', (r) => {
      const post = r.request().method() === 'POST'
      if (post) starts.push(r.request().method())
      return r.fulfill({ status: post ? 202 : 200, json: local(starts.length ? { stage: 'start', starts: false, ran: true } : {}) })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await leaves()
    // On a phone the row says it, and the page behind it starts it.
    const phone = size === 'phone', row = p.locator('.in-lines .settings-item').first(), card = p.locator(phone ? '.machines-panel .behind' : '.db-machine').first()
    const said = () => (phone ? row.locator('.settings-value') : card.locator('.db-machine-state')).innerText()
    if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().click()
    await p.locator('.machines-button').first().click()
    await p.locator('.machines-panel').getByRole('tab', { name: /^Stats/ }).click()
    await expect.poll(said, { timeout: 20_000 }).toBe('Asleep or off, last seen Jan 5')
    if (phone) await row.click()
    expect(await card.getByRole('button', { name: 'Start it' }).count()).toBe(1)
    if (SHOTS) await p.screenshot({ path: `${SHOTS}/${size}-asleep.png`, animations: 'disabled' })
    now({ why: 'stopped', since: seen })
    await expect.poll(said).toMatch(/^Agent stopped, last seen /)
    if (SHOTS) await p.screenshot({ path: `${SHOTS}/${size}-stopped.png`, animations: 'disabled' })
    await card.getByRole('button', { name: 'Start it' }).click()
    await p.getByRole('dialog').getByRole('button', { name: 'Start', exact: true }).click()
    await expect.poll(() => card.innerText()).toContain('Your agent is starting again.')
    expect(starts).toEqual(['POST'])
    if (SHOTS) await p.screenshot({ path: `${SHOTS}/${size}-starting.png`, animations: 'disabled' })
    now({ why: null, since: null })
    await expect.poll(said).toBe('Offline')
  } finally {
    await p.context().close()
    await comes()
  }
}, 90_000)

// The list a phone opens over a thread's name. Its bot came from Discord, and no computer is known to be it.
test.skipIf(!behaviour)('in the members of a copied thread a bot nobody knows is on Discord, and a computer’s says why it is away', async () => {
  const GUILD = '910000000000000077', robot = '900000000000000078', channel = '920000000000000077', thread = '930000000000000070'
  const put = async (path: string, body: unknown) => expect((await fetch(`${f.hub.localUrl}/hub/mirror${path}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status).toBe(200)
  await put(`/guilds/${GUILD}`, { name: 'Copied' })
  await put(`/channels/${channel}`, { guild_id: GUILD, type: 0, name: 'garden' })
  await put('/messages/930000000000000060', { id: '930000000000000060', channel_id: channel, author: { id: robot, username: 'robot', global_name: 'Garden Robot', bot: true }, content: 'Good morning.', timestamp: new Date().toISOString() })
  await put(`/channels/${thread}`, { guild_id: GUILD, type: 11, name: 'Plant the beans', parent_id: channel, owner_id: robot })
  await put('/messages/930000000000000078', { id: '930000000000000078', channel_id: thread, author: { id: robot, username: 'robot', global_name: 'Garden Robot', bot: true }, content: 'Beans are in.', timestamp: new Date().toISOString() })
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${thread}`)
    await p.locator('.chat-header .chat-title').first().click()
    const members = p.locator('.member', { hasText: 'Garden Robot' }).first()
    await members.waitFor()
    if (SHOTS) await p.screenshot({ path: `${SHOTS}/phone-members-copied.png`, animations: 'disabled' })
    const heads = () => p.locator('.panel-section').filter({ hasText: /Discord|Offline|Online/ }).allInnerTexts()
    expect((await heads()).join(' ')).not.toMatch(/Offline/i)
    away = { why: 'asleep', since: seen }
    await f.hub.mirror.machineBot('workstation', { discord_user_id: robot, name: 'Garden Robot' }, 'owner')
    await expect.poll(async () => (await heads()).join(' ')).toMatch(/Online —\s+1/i)
    await leaves()
    await expect.poll(() => members.innerText(), { timeout: 20_000 }).toContain('Asleep or off')
    if (SHOTS) await p.screenshot({ path: `${SHOTS}/phone-members-asleep.png`, animations: 'disabled' })
  } finally {
    await p.context().close()
    await comes()
  }
}, 90_000)
