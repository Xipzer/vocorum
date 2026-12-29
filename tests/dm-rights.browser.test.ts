// A direct message is nobody's to manage, also not for whoever owns the hub: what the hub would refuse there is not offered,
// and what is offered works. The person's own page says nothing of devices while there are none.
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

test.skipIf(!behaviour)('computer: the other\u2019s message can be pinned and not deleted, and the chat has no settings', async () => {
  const p = await f.page()
  try {
    await f.go(p, `#/c/${dm}`)
    await p.getByRole('button', { name: 'More', exact: true }).last().click()
    await p.getByRole('menuitem', { name: 'Copy Link' }).waitFor()
    expect(await p.getByRole('menuitem', { name: 'Edit Channel' }).count()).toBe(0)
    await p.keyboard.press('Escape')
    const said = p.locator('.message', { hasText: 'The door code is on the fridge' }).first()
    await said.locator('.markdown').first().click({ button: 'right' })
    const pin = p.getByRole('menuitem', { name: 'Pin Message' })
    await pin.waitFor()
    expect(await p.getByRole('menuitem', { name: 'Delete Message' }).count()).toBe(0)
    await pin.click()
    await p.getByRole('button', { name: 'Pin', exact: true }).last().click()
    await p.locator('.message.system', { hasText: 'pinned a message' }).waitFor()
  } finally { await p.context().close() }
}, 60_000)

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
