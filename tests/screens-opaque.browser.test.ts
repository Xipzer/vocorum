// On a phone every screen lies over the list: one that paints nothing shows the list through it. A voice room and a
// forum did, in the Vocorum look: its gradient's colour was given to chats alone.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!ready)('a chat, a voice room and a forum each cover the list', async () => {
  const guildId = f.hub.options.config.guildId
  const made = async (type: number, name: string) => (await f.hub.twin.simulateChannelCreate({ guildId, type, name })).id
  const p = await f.page('phone')
  for (const id of [f.demo.website.id, await made(2, 'Lounge'), await made(15, 'Ideas')]) {
    await f.go(p, `#/c/${id}`)
    await p.locator('.app > .chat').waitFor()
    expect(await p.locator('.app > .chat').evaluate((el) => getComputedStyle(el).backgroundColor), id).toMatch(/^rgb\(/)
  }
  await p.context().close()
}, 60_000)
