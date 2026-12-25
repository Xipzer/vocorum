// A request to approve on a computer that has nothing to approve with: no button that must fail, one press asks
// on the phone, and there it opens on the request. Deny works everywhere. The same for secrets and the terminal.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, IOS_APP_FEATURES, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

const LOOK = process.env['LOOK']
const file = async () => (await f.hub.requests.create({ method: 'POST', route: `/client/guilds/${f.hub.options.config.guildId}/invites`, body: { username: 'sam' }, reason: 'Sam helps with the docs', origin: 'an agent' })).id

test.skipIf(!behaviour)('approve on the phone what the computer cannot', async () => {
  const phone = await f.page('phone', { theme: 'dark' }), desk = await f.page('desktop', { theme: 'dark' })
  const id = await file()
  await f.go(phone, NO_CHAT)
  await f.go(desk, NO_CHAT)
  await f.go(desk, `#/requests/${id}`)
  const card = desk.locator('.request-card.pending')
  await card.getByRole('button', { name: 'Approve', exact: true }).waitFor()
  if (LOOK) await card.screenshot({ path: `${LOOK}/before.png` })
  // Its passkey goes: the page hears it without a reload.
  const { devices } = await desk.evaluate(async () => (await fetch('/client/devices')).json()) as { devices: Array<{ id: string; current: boolean }> }
  const mine = devices.find((d) => d.current)!.id
  await f.hub.store.db.execute({ sql: 'DELETE FROM credentials WHERE device_id = ?', args: [mine] })
  f.hub.store.onDevices()
  const there = card.getByRole('button', { name: /^Approve on phone/ })
  await there.waitFor()
  expect(await card.getByRole('button', { name: 'Approve', exact: true }).count()).toBe(0)
  expect(await there.locator('.waits path').first().getAttribute('d')).toMatch(/^M8\.5 1\.5h7a3/) // the phone
  if (LOOK) await card.screenshot({ path: `${LOOK}/after.png` })
  await there.click()
  await there.locator('.waits[data-mark="done"]').waitFor()
  await card.getByText('Sent to phone.').waitFor()
  if (LOOK) await card.screenshot({ path: `${LOOK}/after-press.png` })
  const offer = phone.locator('.open-here')
  await offer.waitFor()
  expect(await offer.innerText()).toMatch(/From desktop\s+Approve: Invite a new person, sam/)
  if (LOOK) await phone.screenshot({ path: `${LOOK}/phone-notice.png` })
  await offer.getByRole('button', { name: /Approve: Invite/ }).tap()
  await phone.locator('.request-card.pending').getByRole('button', { name: 'Approve', exact: true }).waitFor()
  if (LOOK) { await phone.waitForTimeout(500); await phone.screenshot({ path: `${LOOK}/phone-request.png` }) }
  // Already on the request there (he came by the alert): no notice lies over it.
  await f.go(phone, `#/requests/${id}`)
  await phone.locator('.request-card.pending').waitFor()
  await there.click()
  await phone.waitForTimeout(700)
  expect(await offer.count()).toBe(0)
  // A second one, denied on the computer: its notice on the phone goes by itself.
  const second = await file()
  await f.go(phone, NO_CHAT)
  await desk.locator('.request-card.pending').nth(1).waitFor()
  await desk.locator('.request-card.pending').first().getByRole('button', { name: /^Approve on phone/ }).click()
  await offer.waitFor()
  await desk.locator('.request-card.pending').first().getByRole('button', { name: 'Deny' }).click()
  await offer.waitFor({ state: 'detached' })
  expect(second).toBeTruthy()
  await phone.context().close(); await desk.context().close()
}, 90_000)

test.skipIf(!behaviour)('secrets on a device that cannot confirm: remove stays, showing and changing is asked for elsewhere', async () => {
  const phone = await f.page('phone', { theme: 'light' }), desk = await f.page('desktop', { theme: 'light' })
  await f.go(phone, NO_CHAT)
  await f.go(desk, NO_CHAT)
  const { devices } = await desk.evaluate(async () => {
    await fetch('/client/secrets', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'SAMPLE_KEY', value: 'sample', machines: [] }) })
    return (await fetch('/client/devices')).json()
  }) as { devices: Array<{ id: string; current: boolean }> }
  await f.hub.store.db.execute({ sql: 'DELETE FROM credentials WHERE device_id = ?', args: [devices.find((d) => d.current)!.id] })
  f.hub.store.onDevices()
  await desk.getByRole('button', { name: 'Open settings' }).first().click()
  await desk.getByRole('dialog').getByRole('button', { name: 'Secrets', exact: true }).click()
  const page = desk.locator('.settings-list-row.settings-secret')
  await page.waitFor()
  await desk.getByRole('button', { name: /^Show or change on / }).waitFor()
  expect(await page.getByRole('button').allInnerTexts()).toEqual(['Remove'])
  if (LOOK) await desk.screenshot({ path: `${LOOK}/secrets.png` })
  await desk.getByRole('button', { name: /^Show or change on / }).click()
  await phone.locator('.open-here').getByRole('button', { name: /Open Secrets/ }).tap()
  await phone.getByText('SAMPLE_KEY').waitFor()
  await phone.context().close(); await desk.context().close()
}, 90_000)

test.skipIf(!behaviour)('an app whose key is gone: the first press finds it out, and there the other device is offered, or what to do without one', async () => {
  const phone = await f.page('phone', { theme: 'dark' }, { ios: [...IOS_APP_FEATURES, 'step-up'] }), desk = await f.page('desktop', { theme: 'dark' })
  const store = f.hub.store
  const id = await file()
  await f.go(desk, NO_CHAT)
  await f.go(phone, NO_CHAT)
  const device = async (p: typeof phone) => (await p.evaluate(async () => (await fetch('/client/devices')).json()) as { devices: Array<{ id: string; current: boolean }> }).devices.find((d) => d.current)!.id
  const mine = await device(phone), other = await device(desk)
  // The phone is an app with a key behind Face ID; the computer has its passkey.
  await store.db.execute({ sql: 'DELETE FROM credentials WHERE device_id IN (?, ?)', args: [mine, other] })
  await store.addAppKey('a-key', mine, Buffer.alloc(32), Buffer.alloc(65))
  await store.addCredential({ id: 'a-passkey', deviceId: other, publicKey: new Uint8Array(1), counter: 0, transports: [] })
  // What the shell does when iOS has the key no more (homes.rs sign).
  await phone.evaluate(() => {
    const bridge = (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__, invoke = bridge.invoke
    bridge.invoke = async (cmd, args) => {
      if (cmd !== 'approve_request') return invoke(cmd, args)
      await fetch('/client/devices/current/approval-key', { method: 'DELETE' })
      throw "This device's approval key is gone. Confirm on another of your devices, or pair this app again."
    }
  })
  await f.go(phone, `#/requests/${id}`)
  const card = phone.locator('.request-card.pending').first()
  await card.getByRole('button', { name: 'Approve', exact: true }).tap()
  await card.getByRole('button', { name: /^Approve on desktop/ }).waitFor()
  await card.getByText("This device's approval key is gone. Confirm on another of your devices, or pair this app again.").waitFor()
  expect(await card.getByRole('button', { name: 'Approve', exact: true }).count()).toBe(0)
  if (LOOK) await phone.screenshot({ path: `${LOOK}/key-gone.png` })
  // No other either: the phone is not told to add itself.
  await store.db.execute({ sql: 'DELETE FROM credentials WHERE device_id = ?', args: [other] })
  store.onDevices()
  await expect.poll(() => card.locator('.confirm-elsewhere-note').innerText()).toBe('None of your devices can confirm this yet. Add another device')
  await phone.context().close(); await desk.context().close()
}, 90_000)
