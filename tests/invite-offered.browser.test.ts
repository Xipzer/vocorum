import { afterAll, beforeAll, expect, test } from 'vitest'
import { P } from '../src/access.ts'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

// Messages belongs to no server: its Add Friends opens Members of the server he had open last. It asked whether he may
// invite to any of them, and then led to a page without an invite.
let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const may of [true, false]) test.skipIf(!ready)(`Add Friends where the server it opens ${may ? 'takes an invite from him' : 'takes none, though another would'}`, async () => {
  const p = await f.page('phone', {}, { touch: true })
  await rewriteState(p, (s: any) => {
    const of = (manage: boolean) => ({ owner_id: '1', owner: false, permissions: String(P.VIEW_CHANNEL | P.SEND_MESSAGES | (manage ? P.MANAGE_GUILD : 0n)) })
    return { ...s, hub_owner: false, guilds: [...s.guilds.map((g: any) => ({ ...g, ...of(may) })), { ...s.guilds[0], id: '140000000000000077', name: 'Elsewhere', ...of(true) }] }
  })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.rail-item[aria-label="Direct messages"]').first().tap()
  await p.locator('.side-head').getByRole('button', { name: 'New message' }).waitFor()
  expect(await p.locator('.side-head').getByRole('button', { name: 'Add Friends' }).count()).toBe(may ? 1 : 0)
  await p.context().close()
}, 60_000)
