// A reconnect can spend time reading settings after it has read the channel
// list. Revoke a grant during that interval and compare with a new reader.
import { expect, test, vi } from 'vitest'
import { P } from '../src/access.ts'
import { pairedDevice, startTestHub, TestDevice } from './helpers.ts'

test('a state request cannot publish a channel from a grant withdrawn during the read', async () => {
  const t = await startTestHub({ extensions: [] })
  try {
    const owner = await pairedDevice(t.hub)
    const guild = `/client/guilds/${t.config.guildId}`
    const invite = await owner.json(`${guild}/invites`, { method: 'POST', json: { username: 'robin' } })
    const memberId = invite.user.id as string, login = 'robin@example.test'
    await t.hub.store.setProfile(memberId, { tailscaleLogin: login })
    await t.hub.refreshLogins()
    const member = new TestDevice(t.hub, { 'tailscale-user-login': login })
    await member.pair(invite.code)
    const { id } = await owner.json(`${guild}/channels`, { method: 'POST', json: { name: 'project' } })
    t.hub.events.importedHistory(id)
    await t.hub.store.setOutputView(memberId, id, true)
    const read = () => member.json('/client/state')
    const before = await read()
    expect(before.output[id]).toBe(true)
    expect(before.history.versions[id]).toBeDefined()
    const privacy = t.hub.settings.privacy.bind(t.hub.settings)
    const late = vi.spyOn(t.hub.settings, 'privacy').mockImplementationOnce(async user => {
      await owner.json(`/client/channels/${id}/permissions/${memberId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
      return privacy(user)
    })
    const interrupted = await read()
    late.mockRestore()
    const fresh = await read()
    expect(fresh.channels.some((c: { id: string }) => c.id === id)).toBe(false)
    expect.soft(interrupted.channels).toEqual(fresh.channels)
    expect.soft(interrupted.history).toEqual(fresh.history)
    expect.soft(interrupted.output[id]).toBeUndefined()
    expect.soft(fresh.output[id]).toBeUndefined()
    expect((await owner.json('/client/state')).channels.some((c: { id: string }) => c.id === id)).toBe(true)
  } finally {
    vi.restoreAllMocks()
    await t.cleanup()
  }
})

test('if access keeps changing the hub withholds the snapshot and a later request can recover', async () => {
  const t = await startTestHub({ extensions: [] })
  try {
    const owner = await pairedDevice(t.hub)
    const privacy = t.hub.settings.privacy.bind(t.hub.settings)
    const churn = vi.spyOn(t.hub.settings, 'privacy').mockImplementation(async user => {
      t.hub.access.invalidate()
      return privacy(user)
    })
    const reply = await owner.fetch('/client/state')
    expect(reply.status).toBe(503)
    expect(await reply.json()).not.toHaveProperty('channels')
    churn.mockRestore()
    expect((await owner.json('/client/state')).me.id).toBe(t.config.ownerUserId)
  } finally {
    vi.restoreAllMocks()
    await t.cleanup()
  }
})
