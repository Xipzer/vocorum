// "Do it on this computer" under a voice note that no AI plan could listen to: pressed once, a bar in the same place,
// gone with the agent's Retry; and what Setup and health says of it, with its end. The hub's answers are stood in for
// (tests/voice-notes.test.ts has the real ones).

import { Client, GatewayIntentBits, type Message } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, still, type Fold } from './fold-kit.ts'

let f: Fold
let bot: Client
let failed: Message
let logins = 0
const retries: string[] = []
const SAID = "-# ✗ Transcription API returned 422: No AI plan can listen to voice notes yet. Sign in to one that can, or have it done on the hub's computer, in the app."

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const minted = await f.hub.store.addBot('studio-pc')
  await f.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${f.hub.localUrl}/api` } })
  // The demo's own bot may have answered first.
  bot.on('interactionCreate', async (i) => {
    if (i.isChatInputCommand()) { logins++; await i.reply({ flags: 64, content: 'Connect a provider.' }).catch(() => {}) }
    if (i.isButton()) { retries.push(i.customId); await failed.edit({ content: '-# transcribing again', components: [] }); await i.deferUpdate().catch(() => {}) }
  })
  const online = new Promise((resolve) => bot.once('clientReady', resolve))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await online
  await bot.application!.commands.set([{ name: 'login', description: 'Connect an OpenCode provider', defaultMemberPermissions: '8' }], f.hub.options.config.guildId)
}, 120_000)
afterAll(async () => { await bot?.destroy(); await f?.stop() })

type Now = { state: string; percent?: number; why?: string; off: string | null; download_gb: number; asked?: boolean }
async function page(size: 'desktop' | 'phone', first: Partial<Now>, said = SAID) {
  const channel = await bot.channels.fetch(f.demo.kimaki.id)
  if (!channel?.isSendable()) throw new Error('no channel')
  failed = await channel.send({ content: said, components: [{ type: 1, components: [{ type: 2, style: 2, label: 'Retry', custom_id: 'voice_retry:9' }] }] })
  const p = await f.page(size)
  const hub = { now: { state: 'none', off: null, download_gb: 0.8, asked: false, ...first } as Now, puts: [] as object[] }
  await p.route('**/client/voice-notes/setup*', (r) => {
    if (r.request().method() === 'PUT') {
      const body = r.request().postDataJSON() as { on: boolean }
      hub.puts.push(body)
      hub.now = { ...hub.now, ...(body.on ? { state: 'loading', percent: 43, asked: true } : { state: 'none' }) }
    } else if (!r.request().url().includes('message=')) return r.fulfill({ json: { ...hub.now, asked: undefined } })
    return r.fulfill({ json: hub.now })
  })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const row = p.locator('.voice-note-row').last()
  await row.waitFor()
  await p.waitForTimeout(500)
  return { p, hub, row }
}
async function health(p: Page) {
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('button', { name: 'User settings' }).click()
  await p.locator('.settings-nav-item', { hasText: /^Setup and health$/ }).click()
}

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`one press, a bar in its place, and the agent's Retry ends it: ${size}`, async () => {
  const { p, hub, row } = await page(size, {})
  await still(p, `voice-note-offer-${size}`)
  if (behaviour) {
    expect(await row.innerText()).toContain("This voice note couldn't be turned into text.")
    expect(await row.innerText()).not.toContain('422')
    expect(await row.getByRole('button').allTextContents()).toEqual(['Do it on this computer (0.8 GB)', 'Sign in to your AI plan', 'Retry'])
    await row.getByRole('button', { name: 'Sign in to your AI plan' }).click()
    await expect.poll(() => logins).toBeGreaterThan(0)
  }
  await row.getByRole('button', { name: /^Do it on this computer/ }).click()
  await row.getByText('Writing this one out as soon as it is ready').waitFor()
  await expect.poll(() => row.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('43')
  const message = p.locator('.message', { has: p.locator('.voice-note-row') }).last()
  expect(await message.evaluate((el) => [el.classList.contains('failed'), el.classList.contains('needs')])).toEqual([false, false])
  expect(hub.puts).toEqual([{ on: true, channel: f.demo.kimaki.id, message: failed.id }])
  expect(await row.getByRole('button').count()).toBe(0)
  await still(p, `voice-note-loading-${size}`)
  if (behaviour) {
    hub.now = { ...hub.now, state: 'on' }
    await expect.poll(() => row.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('100')
    // As the hub does then.
    await failed.edit({ content: '-# transcribing again', components: [] })
    await expect.poll(() => p.locator('.voice-note-row').count(), { timeout: 10_000 }).toBe(0)
  } else await failed.delete()
  await p.context().close()
}, 60_000)

test.skipIf(!ready || !behaviour)('three buttons turn into one bar in one move, not at once', async () => {
  const { p, row } = await page('phone', {})
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await p.evaluate(`(() => {
    const above = [...document.querySelectorAll('.message')].at(-2), tops = window.__tops = []
    const look = () => { tops.push(above.getBoundingClientRect().top); if (tops.length < 90) requestAnimationFrame(look) }
    look()
  })()`)
  await row.getByRole('button', { name: /^Do it on this computer/ }).click()
  await expect.poll(() => p.evaluate('window.__tops.length')).toBe(90)
  const tops = await p.evaluate('window.__tops') as number[]
  const way = tops.at(-1)! - tops[0]!, steps = tops.slice(1).map((y, i) => Math.abs(y - tops[i]!))
  expect(Math.abs(way)).toBeGreaterThan(60)
  expect(steps.filter((s) => s > 0.5).length).toBeGreaterThanOrEqual(3)
  await failed.delete()
  await p.context().close()
}, 60_000)

test.skipIf(!ready || !behaviour)('one the hub was not asked, one that cannot, one after it is on, one that failed otherwise: only what helps there', async () => {
  for (const [first, buttons, said] of [
    [{}, ['Sign in to your AI plan', 'Retry'], '✗ Voice transcription needs ChatGPT signed in to OpenCode, or an OpenAI or Gemini API key.'],
    [{ state: 'on' }, ['Retry'], '✗ Transcription API returned 422: This is a long note. Its text comes here by itself in a few minutes.'],
    [{ off: 'It needs a computer with 4 GB of memory.' }, ['Sign in to your AI plan', 'Retry']],
    [{ state: 'on', download_gb: 0 }, ['Retry']],
    [{ state: 'failed', why: 'The connection broke.', asked: true }, ['Try again', 'Sign in to your AI plan', 'Retry']],
  ] as Array<[Partial<Now>, string[], string?]>) {
    const { p, row } = await page('desktop', first, said)
    await expect.poll(() => row.getByRole('button').allTextContents(), { timeout: 10_000 }).toEqual(buttons)
    if (said?.includes('long note')) {
      expect(await row.innerText()).toContain('This is a long note. Its text comes here by itself in a few minutes.')
      expect(await p.locator('.message.failed, .message.needs').count()).toBe(0)
    }
    if (buttons.length === 1) {
      await row.getByRole('button').click()
      await expect.poll(() => retries.length).toBeGreaterThan(0)
      await expect.poll(() => p.locator('.voice-note-row').count(), { timeout: 10_000 }).toBe(0)
    }
    await failed.delete()
    await p.context().close()
  }
}, 90_000)

test.skipIf(!ready)('Setup and health says that it is on and takes it away, after a question', async () => {
  const { p, hub } = await page('desktop', { state: 'on', download_gb: 0 })
  await health(p)
  const group = p.locator('.settings-group', { has: p.getByRole('heading', { name: 'Voice notes', exact: true }) })
  await group.waitFor()
  await p.waitForTimeout(500)
  await group.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await still(p, 'voice-notes-settings')
  if (behaviour) {
    await group.getByRole('button', { name: 'Remove' }).click()
    expect(hub.puts).toEqual([])
    await group.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click()
    await expect.poll(() => hub.puts).toEqual([{ on: false }])
    await group.waitFor({ state: 'detached' })
  }
  await failed.delete()
  await p.context().close()
}, 60_000)
