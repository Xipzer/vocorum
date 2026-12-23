// A thread the hub stops showing him leaves the list, and a view open on it closes to its parent
// channel with a short notice: never a chat left open on a thread he can no longer see, and never
// a dead "Channel unavailable" page in its place. The hub withdraws it as a permission change does
// (its access view stops naming it), then says ACCESS_CHANGED.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'
import { wholeState } from './helpers.ts'

let f: Fold
const hidden = new Set<string>()
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const view = f.hub.access.view.bind(f.hub.access)
  vi.spyOn(f.hub.access, 'view').mockImplementation(async user => {
    const before = await view(user)
    if (user !== f.owner || !hidden.size) return before
    const channels = new Map(before.channels), listed = new Map(before.listed)
    for (const id of hidden) { channels.delete(id); listed.delete(id) }
    return { ...before, channels, listed }
  })
}, 25_000)
afterAll(async () => { vi.restoreAllMocks(); await f?.stop() })

async function hide(p: Page, id: string) {
  hidden.add(id)
  const reply = p.waitForResponse(r => new URL(r.url()).pathname === '/client/state')
  const guildId = f.demo.website.guildId
  f.hub.events.send('ACCESS_CHANGED', { guild_id: guildId }, { guildId })
  await reply
}

const where = (p: Page, name: string) => p.evaluate(name => ({
  hash: location.hash,
  unavailable: Boolean(document.querySelector('.app > .chat.no-channel')),
  listed: Array.from(document.querySelectorAll('.sidebar .channel')).some(e => (e.textContent ?? '').includes(name)),
  notice: Array.from(document.querySelectorAll('.snackbar, .notice')).map(e => (e.textContent ?? '').trim()).join(' | '),
}), name)

for (const size of ['desktop', 'phone'] as const) for (const open of ['open', 'listed'] as const) {
  test.skipIf(!ready)(`a thread the hub hides leaves the list${open === 'open' ? ' and its open view closes to its parent' : ''}: ${size}`, async () => {
    const p = await f.page(size)
    const name = `Hidden ${size} ${open}`
    const thread = await (await f.demo.website.send(`Start ${name}`)).startThread({ name })
    await thread.send(`Inside ${name}`)
    try {
      if (engine === 'webkit') await pairedEvents(f, p)
      const parent = f.demo.website.id
      await f.go(p, `#/c/${open === 'open' ? thread.id : parent}`)
      if (open === 'open') await p.locator('.app > .chat', { hasText: `Inside ${name}` }).first().waitFor()
      if (size === 'phone' && open === 'listed') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await hide(p, thread.id)
      await expect.poll(async () => (await where(p, name)).hash, { timeout: 5000 }).toBe(`#/c/${parent}`)
      await p.waitForTimeout(400)
      const after = await where(p, name)
      expect.soft(after.unavailable).toBe(false)
      expect.soft(after.listed).toBe(false)
      expect.soft(await p.locator('.app > .chat', { hasText: `Inside ${name}` }).count()).toBe(0)
      if (open === 'open') expect.soft(after.notice).toMatch(/no longer available/i)
      else expect.soft(after.notice).toBe('')
    } finally { hidden.clear(); await p.context().close() }
  }, 30_000)
}

const route = (p: Page) => p.evaluate(() => history.state?.vocorumRoute ?? null)
const title = (p: Page) => p.evaluate(() => (document.querySelector('.app > .chat .chat-title')?.textContent ?? '').trim())

// Opened from its channel, the thread's entry is the one after the channel's: closing to the
// channel steps back onto it, so the first Back goes where it went before the channel (batch370 H1:
// it left two entries of the channel, and the first Back did nothing). Opened from elsewhere, its
// entry becomes the channel's and keeps its place in the window's count, and the first Back goes
// where it went before the thread.
for (const size of ['desktop', 'phone'] as const) for (const from of ['its channel', 'elsewhere'] as const) {
  test.skipIf(!ready)(`a hidden thread opened from ${from} closes to its channel, and the first Back goes on: ${size}`, async () => {
    const p = size === 'phone' ? await f.page('phone', {}, { touch: true, ios: true }) : await f.page('desktop')
    const name = `Back ${size} ${from}`
    const thread = await (await f.demo.website.send(`Start ${name}`)).startThread({ name })
    await thread.send(`Inside ${name}`)
    try {
      if (engine === 'webkit') await pairedEvents(f, p)
      const parent = f.demo.website.id, before = f.demo.kimaki.id
      await f.go(p, `#/c/${before}`)
      await p.waitForTimeout(400)
      if (from === 'its channel') {
        await p.evaluate(h => { location.hash = h }, `#/c/${parent}`)
        await p.waitForTimeout(400)
      }
      await p.evaluate(h => { location.hash = h }, `#/c/${thread.id}`)
      await p.locator('.app > .chat', { hasText: `Inside ${name}` }).first().waitFor()
      const at = await route(p)
      await hide(p, thread.id)
      await expect.poll(async () => (await where(p, name)).hash, { timeout: 5000 }).toBe(`#/c/${parent}`)
      await p.waitForTimeout(400)
      expect.soft((await where(p, name)).notice).toMatch(/no longer available/i)
      expect.soft(await route(p), 'the channel stands on a counted entry').toBe(from === 'its channel' ? at! - 1 : at)
      await p.goBack()
      await expect.poll(async () => (await where(p, name)).hash, { timeout: 5000 }).toBe(`#/c/${before}`)
      await expect.poll(() => title(p)).toMatch(/kimaki/)
    } finally { hidden.clear(); await p.context().close() }
  }, 30_000)
}

// A thread made while an access check is on its way: the check's answer predates it, but it is
// still his (batch370 H2: it was withdrawn, with the notice and a move to its channel, then came
// back with the events replayed after the answer). Only what the hub listed before the check, in
// the servers it checked, can be withdrawn.
for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!ready)(`a thread made during an access check stays open and listed: ${size}`, async () => {
    const p = await f.page(size)
    const name = `During ${size}`
    try {
      if (engine === 'webkit') await pairedEvents(f, p)
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.waitForTimeout(400)
      // The check's answer is read from the hub at once and held back until the thread is open.
      let release!: () => void
      const held = new Promise<void>(r => { release = r })
      let asked!: () => void
      const seen = new Promise<void>(r => { asked = r })
      await p.route('**/client/state*', async r => {
        const answer = await wholeState(r)
        asked()
        await held
        await r.fulfill({ response: answer })
      })
      const reply = p.waitForResponse(r => new URL(r.url()).pathname === '/client/state')
      const guildId = f.demo.website.guildId
      f.hub.events.send('ACCESS_CHANGED', { guild_id: guildId }, { guildId })
      await seen
      const thread = await (await f.demo.website.send(`Start ${name}`)).startThread({ name })
      await thread.send(`Inside ${name}`)
      await p.evaluate(h => { location.hash = h }, `#/c/${thread.id}`)
      await p.locator('.app > .chat', { hasText: `Inside ${name}` }).first().waitFor()
      release()
      await reply
      await p.waitForTimeout(1200)
      const after = await where(p, name)
      expect.soft(after.hash).toBe(`#/c/${thread.id}`)
      expect.soft(after.notice).toBe('')
      expect.soft(await p.locator('.app > .chat', { hasText: `Inside ${name}` }).count()).toBeGreaterThan(0)
    } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
  }, 30_000)
}
