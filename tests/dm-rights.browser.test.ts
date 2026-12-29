// A direct message as a new person meets it: what stands there and what does not.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { memberDevice } from './helpers.ts'

let f: Fold, dm: string
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const robin = await memberDevice(f.hub, 'robin')
  dm = (await robin.device.json('/client/dms', { method: 'POST', json: { recipient_id: f.owner } })).id
  await robin.device.json(`/client/channels/${dm}/messages`, { method: 'POST', json: { content: 'The door code is on the fridge' } })
}, 120_000)
afterAll(async () => { await f?.stop() })

test.skipIf(!behaviour)('phone: the page of a person who is not here has no empty Devices', async () => {
  const p = await f.page('phone', undefined, { touch: true } as never)
  try {
    await f.go(p, `#/c/${dm}`)
    await p.locator('.chat-header .chat-title').tap()
    await p.locator('.profile-name', { hasText: 'robin' }).waitFor()
    await p.getByRole('button', { name: 'Message', exact: true }).waitFor()
    expect(await p.locator('.profile-body .profile-heading').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
