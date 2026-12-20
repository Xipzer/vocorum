// A server removed from the hub while a page shows it (DELETE /admin/guilds/<id>, GUILD_DELETE):
// it leaves the rail at once, and a chat of it that is open leaves for the home server.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { readSecret } from '../src/config.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)('a removed server leaves the rail, and its open chat leaves for the home server', async () => {
  const garden = await f.hub.store.addGuild('Garden')
  await f.hub.reload()
  const beds = await f.hub.twin.simulateChannelCreate({ guildId: garden.id, name: 'beds' })
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${beds.id}`)
    const rail = p.locator('.rail button.rail-item[title="Garden"]')
    await expect.poll(() => rail.getAttribute('aria-current')).toBe('true')
    await expect.poll(() => p.locator('.side-title').innerText()).toContain('Garden')

    const removed = await fetch(`http://127.0.0.1:${f.hub.port}/admin/guilds/${garden.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${readSecret(f.hub.options.paths.adminToken)}` } })
    expect(removed.status).toBe(200)

    await rail.waitFor({ state: 'detached' })
    await expect.poll(() => p.evaluate(() => location.hash)).not.toContain(beds.id)
    await expect.poll(() => p.locator('.side-title').innerText()).toContain(f.hub.options.config.guildName)
    await expect.poll(() => p.locator('.rail button.rail-item:not(.rail-global)[aria-current="true"]').getAttribute('title')).toBe(f.hub.options.config.guildName)
  } finally {
    await p.context().close()
  }
})
