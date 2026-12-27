// A friend with full access, for real: two people's windows on one hub. The owner sees the line as it is given, ends
// it with one press, and the friend's open window leaves the chats and says why.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { P } from '../src/access.ts'
import { ready, signedContext, startFold, still, type Fold } from './fold-kit.ts'
import { memberDevice } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!ready)('given, seen at once, ended with one press; the friend’s window is out', async () => {
  const guildId = f.hub.options.config.guildId
  const sam = await memberDevice(f.hub, 'Sam'), login = sam.device.tailscaleLogin!
  const me = await f.page('desktop')
  await f.go(me, `#/c/${f.demo.website.id}`)
  const line = me.locator('.access-line')
  expect(await line.count()).toBe(0)
  const context = await f.browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': login } })
  await signedContext(context, sam.device.cookie!, f.origin, login)
  const his = await context.newPage()
  await f.go(his, `#/c/${f.demo.website.id}`)
  // A role that may give orders to the agents: the line is there in the open window.
  const api = (path: string, method: string, json: unknown) => me.evaluate(([path, method, json]) => fetch(path as string, { method: method as string, headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) }).then((r) => r.json()), [path, method, json] as const)
  const role = await api(`/client/guilds/${guildId}/roles`, 'POST', { name: 'Helpers', permissions: String(P.MANAGE_GUILD) })
  await api(`/client/guilds/${guildId}/members/${sam.userId}/roles`, 'PUT', { roles: [role.id] })
  await line.getByText('Sam has full access to this computer').waitFor()
  // Made in that time: the sheet lists it, and Remove takes it away.
  const extra = await api(`/client/guilds/${guildId}/roles`, 'POST', { name: 'Night shift', permissions: '0' })
  // The friend has no such line.
  expect(await his.locator('.access-line').count()).toBe(0)
  await line.getByRole('button', { name: 'End access' }).click()
  const sheet = me.getByRole('dialog', { name: 'Sam is out' })
  await sheet.getByText('Signed out on 1 device, taken out of 1 server.').waitFor()
  await sheet.getByRole('button', { name: 'Undo' }).waitFor()
  await still(me, 'friend-ended')
  const made = sheet.locator('li', { hasText: 'Night shift' })
  await made.getByRole('button', { name: 'Remove' }).click()
  await made.waitFor({ state: 'detached' })
  expect(await f.hub.twin.prisma.role.count({ where: { id: extra.id } })).toBe(0)
  await line.waitFor({ state: 'detached' })
  // His open window leaves by itself, and the hub gives a browser that asks for the app one line: no data and no app.
  await his.getByRole('heading', { name: "You don't have access here" }).waitFor({ timeout: 25_000 })
  expect(await his.locator('.message, .sidebar').count()).toBe(0)
  await still(his, 'friend-out')
  for (const p of [me, his]) { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 90_000)

test.skipIf(!ready)('undone within its time: he is in the servers again, and his devices are not', async () => {
  const guildId = f.hub.options.config.guildId
  const kim = await memberDevice(f.hub, 'Kim')
  const role = (await f.hub.twin.prisma.role.findMany({ where: { guildId } })).find((r) => r.name === 'Helpers')!
  const me = await f.page('desktop')
  await f.go(me, `#/c/${f.demo.website.id}`)
  await me.evaluate(([path, roles]) => fetch(path as string, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ roles }) }), [`/client/guilds/${guildId}/members/${kim.userId}/roles`, [role.id]] as const)
  await me.locator('.access-line').getByRole('button', { name: 'End access' }).click()
  await me.getByRole('dialog', { name: 'Kim is out' }).getByRole('button', { name: 'Undo' }).click()
  await me.getByRole('dialog', { name: 'Kim is back in your servers' }).waitFor()
  expect((await kim.device.fetch('/client/state')).status).toBeGreaterThanOrEqual(401)
  expect(await f.hub.twin.prisma.guildMember.count({ where: { guildId, userId: kim.userId } })).toBe(1)
  await me.context().close()
}, 60_000)
