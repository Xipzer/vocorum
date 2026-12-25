// What people wrote on a copied Discord server comes in every few minutes, without an event for each message. Its end
// reads the state and the chat on screen again, and leaves everything else as it is: it changed nobody's rights.
import { generateSnowflake } from 'discord-digital-twin/src'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)('an import that ends shows what it brought and closes nothing; one that brought nothing asks for nothing', async () => {
  const channel = await f.demo.kimaki.guild.channels.create({ name: 'harbour', parent: f.demo.kimaki.parentId })
  await channel.send('Tides for the week')
  const p = await f.page('desktop')
  try {
    const asked: string[] = []
    p.on('request', (r) => { const { pathname } = new URL(r.url()); if (pathname.startsWith('/client/')) asked.push(pathname) })
    await f.go(p, `#/c/${channel.id}`)
    await p.locator('.chat-history .message', { hasText: 'Tides for the week' }).waitFor()
    await p.locator('.side-title').click()
    const menu = p.getByRole('menuitemcheckbox', { name: 'Hide Muted Channels' })
    await menu.waitFor()
    await p.waitForTimeout(500)
    asked.length = 0
    const id = generateSnowflake()
    await f.hub.mirror.bulk([{ id, channel_id: channel.id, author: { id: '960000000000000031', username: 'Sam' }, content: 'High water at nine', timestamp: new Date().toISOString() } as never])
    await f.hub.events.importEnded(null)
    await p.locator('.chat-history .message', { hasText: 'High water at nine' }).waitFor()
    expect(await menu.isVisible()).toBe(true)
    expect(asked).toContain('/client/state')
    expect(asked.filter((path) => path.startsWith(`/client/threads/`) || path.endsWith('/links'))).toEqual([])

    await p.waitForTimeout(500)
    asked.length = 0
    await f.hub.events.importEnded(null)
    await p.waitForTimeout(500)
    expect(asked).toEqual([])
  } finally { await p.context().close() }
}, 60_000)
