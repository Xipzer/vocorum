// The secrets vault (src/vault.ts): stored encrypted, listed by name only, seen or changed only
// after a fresh passkey, and used by agents of the machines it allows, each use recorded.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { TestDevice, pairedDevice, startTestHub } from './helpers.ts'

const VALUE = 'ghp_vaultTestValue0123456789abcdefABCDEF'
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, member: TestDevice
let runner: string, other: string

const bot = (pathname: string, init: { method?: string; json?: unknown } = {}, credential = runner) =>
  fetch(`${t.hub.localUrl}${pathname}`, { method: init.method ?? 'GET', headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, ...(init.json !== undefined && { body: JSON.stringify(init.json) }) })
const use = (name: string, thread = '1001', credential = runner) => bot('/hub/secrets/use', { method: 'POST', json: { name, thread } }, credential)

// A fresh passkey for one action on one secret.
async function confirmed(device: TestDevice, name: string, action: 'reveal' | 'change') {
  const { challengeId, options } = await device.json(`/client/secrets/${name}/confirm`, { method: 'POST', json: { action } })
  return { challengeId, response: device.authenticator.authenticate(options, device.origin) }
}

beforeAll(async () => {
  vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: 'reader@example.test' })
  const one = await t.hub.store.addBot('fixture-runner'), two = await t.hub.store.addBot('fixture-other')
  runner = `${one.clientId}:${one.secret}`
  other = `${two.clientId}:${two.secret}`
  await t.hub.reload()
  member = new TestDevice(t.hub, { 'tailscale-user-login': 'reader@example.test' })
  await member.pair(invite.code)
})
afterAll(async () => {
  try {
    if (t) await t.cleanup()
  } finally {
    vi.unstubAllEnvs()
  }
})

test('a secret is stored encrypted and listed by name only', async () => {
  const added = await owner.json('/client/secrets', { method: 'POST', json: { name: 'GITHUB_TOKEN', value: VALUE, machines: ['Fixture-Runner'] } })
  expect(added).toMatchObject({ name: 'GITHUB_TOKEN', machines: ['fixture-runner'], last_used: null })
  const listed = await owner.fetch('/client/secrets')
  const text = await listed.text()
  expect(text).toContain('GITHUB_TOKEN')
  expect(text).not.toContain(VALUE)
  // Names as agents write them, one per person, machines the person can see.
  expect((await owner.fetch('/client/secrets', { method: 'POST', json: { name: 'github token', value: 'x' } })).status).toBe(400)
  expect((await owner.fetch('/client/secrets', { method: 'POST', json: { name: 'GITHUB_TOKEN', value: 'x' } })).status).toBe(409)
  expect((await owner.fetch('/client/secrets', { method: 'POST', json: { name: 'OTHER', value: 'x', machines: ['nowhere'] } })).status).toBe(400)
  // Not in the database file, and the key is the hub's alone.
  await t.hub.store.db.execute('PRAGMA wal_checkpoint(FULL)').catch(() => {})
  for (const file of fs.readdirSync(t.paths.root).filter((f) => f.startsWith('hub.db'))) expect(fs.readFileSync(path.join(t.paths.root, file)).includes(VALUE)).toBe(false)
  expect(fs.statSync(t.paths.vaultKey).mode & 0o077).toBe(0)
  // Another person sees none of it.
  expect((await member.json('/client/secrets')).secrets).toEqual([])
})

test('seeing or changing a value needs a fresh passkey, for that secret and that action', async () => {
  expect((await owner.fetch('/client/secrets/GITHUB_TOKEN/reveal', { method: 'POST', json: {} })).status).toBe(400)
  const reveal = await confirmed(owner, 'GITHUB_TOKEN', 'reveal')
  // A confirmation to see it cannot change it.
  expect((await owner.fetch('/client/secrets/GITHUB_TOKEN', { method: 'PUT', json: { ...reveal, value: 'changed' } })).status).toBe(400)
  const again = await confirmed(owner, 'GITHUB_TOKEN', 'reveal')
  expect(await owner.json('/client/secrets/GITHUB_TOKEN/reveal', { method: 'POST', json: again })).toEqual({ name: 'GITHUB_TOKEN', value: VALUE })
  // Once only.
  expect((await owner.fetch('/client/secrets/GITHUB_TOKEN/reveal', { method: 'POST', json: again })).status).toBe(400)
  // Nobody else can ask to confirm for it.
  expect((await member.fetch('/client/secrets/GITHUB_TOKEN/confirm', { method: 'POST', json: { action: 'reveal' } })).status).toBe(404)
})

test('agents of an allowed machine use it by name, and each use is recorded without the value', async () => {
  expect(await (await bot('/hub/secrets?thread=1001')).json()).toEqual({ names: ['GITHUB_TOKEN'] })
  expect(await (await use('GITHUB_TOKEN')).json()).toEqual({ name: 'GITHUB_TOKEN', value: VALUE })
  // Another machine, or no thread: nothing.
  expect((await use('GITHUB_TOKEN', '1001', other)).status).toBe(404)
  expect(await (await bot('/hub/secrets?thread=1001', {}, other)).json()).toEqual({ names: [] })
  expect((await bot('/hub/secrets/use', { method: 'POST', json: { name: 'GITHUB_TOKEN' } })).status).toBe(400)
  expect((await fetch(`${t.hub.localUrl}/hub/secrets/use`, { method: 'POST', body: '{}' })).status).toBe(401)
  const uses = await owner.json('/client/secrets/GITHUB_TOKEN/uses')
  expect(uses.uses).toEqual([{ machine: 'fixture-runner', thread: '1001', at: expect.any(Number) }])
  expect(JSON.stringify(uses)).not.toContain(VALUE)
  expect((await owner.json('/client/secrets')).secrets[0].last_used).toMatchObject({ machine: 'fixture-runner', thread: '1001' })
})

test('a member\'s secret works only in threads that member can see', async () => {
  await member.json('/client/secrets', { method: 'POST', json: { name: 'READER_KEY', value: 'reader-value', machines: [] } })
  // Machines a member cannot see cannot be given.
  expect((await member.fetch('/client/secrets', { method: 'POST', json: { name: 'READER_TWO', value: 'x', machines: ['fixture-runner'] } })).status).toBe(400)
  expect((await use('READER_KEY')).status).toBe(404)
})

test('a changed value or machine list applies at once; a removed secret is gone', async () => {
  const change = await confirmed(owner, 'GITHUB_TOKEN', 'change')
  await owner.json('/client/secrets/GITHUB_TOKEN', { method: 'PUT', json: { ...change, value: 'new-value' } })
  expect(await (await use('GITHUB_TOKEN')).json()).toEqual({ name: 'GITHUB_TOKEN', value: 'new-value' })
  // A computer that is gone: whatever else is changed can be saved, it can be taken off, and never be let in again.
  await t.hub.store.db.execute(`UPDATE vault_secrets SET machines = '["fixture-runner","gone"]' WHERE name = 'GITHUB_TOKEN'`)
  const save = async (machines: string[]) => owner.fetch('/client/secrets/GITHUB_TOKEN', { method: 'PUT', json: { ...(await confirmed(owner, 'GITHUB_TOKEN', 'change')), machines } })
  expect(await (await save(['fixture-runner', 'gone'])).json()).toMatchObject({ machines: ['fixture-runner', 'gone'] })
  expect(await (await save(['fixture-runner'])).json()).toMatchObject({ machines: ['fixture-runner'] })
  expect((await save(['fixture-runner', 'gone'])).status).toBe(400)
  const narrow = await confirmed(owner, 'GITHUB_TOKEN', 'change')
  const { updated_at } = (await owner.json('/client/secrets')).secrets.find((s: { name: string }) => s.name === 'GITHUB_TOKEN')
  expect(await owner.json('/client/secrets/GITHUB_TOKEN', { method: 'PUT', json: { ...narrow, machines: [] } })).toMatchObject({ machines: [], updated_at })
  expect((await use('GITHUB_TOKEN')).status).toBe(404)
  await owner.json('/client/secrets/GITHUB_TOKEN', { method: 'DELETE' })
  expect((await owner.json('/client/secrets')).secrets).toEqual([])
})

test('a message from the app that looks like a key is held back before any agent or Discord gets it', async () => {
  const channel = t.config.guildId
  const channels = await owner.json(`/client/guilds/${channel}/channels`).catch(() => null)
  const text = (channels as Array<{ id: string; type: number }> | null)?.find((c) => c.type === 0)?.id ?? (await t.hub.twin.prisma.channel.findFirstOrThrow({ where: { type: 0 } })).id
  const key = 'sk-ant-api03-heldBackValue0123456789abcdefghij'
  const content = `here is the key ${key} thanks`
  const held = await owner.fetch(`/client/channels/${text}/messages`, { method: 'POST', json: { content } })
  expect(held.status).toBe(409)
  const body = await held.json()
  expect(body).toMatchObject({ reason: 'looks_secret', spans: [{ kind: 'openai_or_anthropic_key', start: content.indexOf(key), end: content.indexOf(key) + key.length }] })
  expect(await t.hub.twin.prisma.message.count({ where: { content: { contains: key } } })).toBe(0)
  // Moved to the vault, the message carries its name; or the person sends it anyway.
  const named = await owner.json(`/client/channels/${text}/messages`, { method: 'POST', json: { content: 'use [secret: ANTHROPIC_KEY]' } })
  expect(named.content).toBe('use [secret: ANTHROPIC_KEY]')
  expect((await owner.fetch(`/client/channels/${text}/messages`, { method: 'POST', json: { content, secret_ok: true } })).status).toBe(200)
  // An edit is checked the same way.
  expect((await owner.fetch(`/client/channels/${text}/messages/${named.id}`, { method: 'PATCH', json: { content } })).status).toBe(409)
})
