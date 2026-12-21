// X057: someone only on Discord, brought in by a machine's mirror, read Offline in the member list while
// online on Discord: the hub has no Discord presence for them. They are listed apart, under "On Discord",
// with no status dot, and their profile says where they are; people on Vocorum keep Online and Offline.
import { Client, GatewayIntentBits } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

const GUILD = '910000000000000078'
const CHANNEL = '920000000000000078'
const FRIEND = '900000000000000078'
let f: Fold, credential = ''

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const desk = await f.hub.store.addBot('desk')
  credential = `${desk.clientId}:${desk.secret}`
  await f.hub.reload()
  const put = (path: string, body: unknown) =>
    fetch(`${f.hub.localUrl}/hub/mirror${path}`, { method: 'PUT', headers: { authorization: `Bot ${desk.clientId}:${desk.secret}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect((await put(`/guilds/${GUILD}`, { name: 'Friends' })).status).toBe(200)
  expect((await put(`/channels/${CHANNEL}`, { guild_id: GUILD, type: 0, name: 'hangout' })).status).toBe(200)
  const message = { id: '930000000000000078', channel_id: CHANNEL, author: { id: FRIEND, username: 'falcon', global_name: 'Falcon' }, content: 'Anyone around?', timestamp: new Date().toISOString() }
  expect((await put(`/messages/${message.id}`, message)).status).toBe(200)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

// The member group heading over a person's row.
const sectionOf = (p: Page, name: string) => p.locator('.members-panel .member', { hasText: name }).evaluate((el) => {
  let n: Element | null = el
  while (n && !n.classList.contains('panel-section')) n = n.previousElementSibling ?? n.parentElement?.previousElementSibling ?? null
  return n?.textContent?.replace(/\s+/g, ' ').trim()
})

test.skipIf(!ready)('mobile member search keeps an unreported Discord presence separate from Offline', async () => {
  const p = await f.page('phone', { theme: 'dark' }, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${CHANNEL}`)
    await p.locator('.message', { hasText: 'Anyone around?' }).waitFor()
    await p.locator('.chat-header').getByRole('button', { name: /search/i }).first().tap()
    await p.getByRole('tab', { name: 'Members' }).tap()
    const friend = p.locator('.search-panel .member', { hasText: 'Falcon' })
    await friend.waitFor()
    expect(await friend.evaluate(el => el.parentElement?.previousElementSibling?.textContent)).toBe('On Discord — 1')
    expect(await friend.locator('.presence').count()).toBe(0)
    expect(await friend.evaluate(el => el.classList.contains('away'))).toBe(false)
    await friend.tap()
    expect(await p.locator('.search-page-field input').inputValue()).toBe('from:falcon ')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('someone only on Discord: their Discord dot when a machine reports it, else under On Discord without a dot, never Offline', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${CHANNEL}`)
    await p.locator('.message', { hasText: 'Anyone around?' }).waitFor()
    await p.getByRole('button', { name: 'Members', exact: true }).click()
    const friend = p.locator('.members-panel .member', { hasText: 'Falcon' })
    await friend.waitFor()
    const heads = await p.locator('.members-panel .panel-section').allInnerTexts()
    expect(heads.map((h) => h.replace(/\s+/g, ' ').trim())).toContain('On Discord — 1')
    // The section right before Falcon is On Discord, and Falcon has no status dot and is not dimmed.
    expect(await sectionOf(p, 'Falcon')).toBe('On Discord — 1')
    expect(await friend.locator('.presence').count()).toBe(0)
    expect(await friend.evaluate((el) => el.classList.contains('away'))).toBe(false)
    await friend.click()
    await p.getByText('On Discord, not yet on Vocorum').first().waitFor()
    await p.keyboard.press('Escape')

    // A machine's bot with the Presence intent reports Falcon idle on Discord: the Discord dot, in his normal
    // group; when that bot goes, so does what it said.
    const bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${f.hub.localUrl}/api` } })
    const ready = new Promise<void>((r) => bot.once('clientReady', () => r()))
    await bot.login(credential)
    await ready
    const said = await fetch(`${f.hub.localUrl}/hub/mirror/presences`, { method: 'PUT', headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ guild_id: GUILD, whole: true, presences: [{ user_id: FRIEND, status: 'idle' }] }) })
    expect(said.status).toBe(200)
    await expect.poll(() => friend.locator('.presence').getAttribute('class')).toBe('presence idle')
    expect(await sectionOf(p, 'Falcon')).toMatch(/^Online — \d+$/)
    expect(await friend.locator('.member-note').innerText()).toBe('On Discord')
    await friend.click()
    await p.getByText('Idle on Discord, not yet on Vocorum').first().waitFor()
    await p.keyboard.press('Escape')
    await bot.destroy()
    await expect.poll(() => friend.locator('.presence').count()).toBe(0)
    expect(await sectionOf(p, 'Falcon')).toBe('On Discord — 1')
  } finally { await p.context().close() }
}, 90_000)
