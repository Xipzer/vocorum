// A thread the hub stops showing him leaves the list, and a view open on it closes to its parent
// channel with a short notice: never a chat left open on a thread he can no longer see, and never
// a dead "Channel unavailable" page in its place. The hub withdraws it as a permission change does
// (its access view stops naming it), then says ACCESS_CHANGED.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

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
