import { expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { initHub, snowflake } from '../src/config.ts'
import { memberDevice, pairedDevice, startTestHub, type TestDevice, waitFor } from './helpers.ts'

test('Home can finish after registration without a second machine update; only the owner hears it', async () => {
  const t = await startTestHub({ extensions: [] })
  const { hub, config, paths } = t
  const sockets: WebSocket[] = []
  const listen = async (device: TestDevice) => {
    const socket = new WebSocket(hub.localUrl.replace('http:', 'ws:') + '/client/events', {
      headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': device.tailscaleLogin },
    })
    sockets.push(socket)
    const events: Array<{ t: string; d: unknown }> = []
    socket.on('message', raw => events.push(JSON.parse(String(raw))))
    await waitFor(() => events.some(e => e.t === 'HELLO'))
    return events
  }
  try {
    const owner = await pairedDevice(hub)
    const { device: member } = await memberDevice(hub, 'reader')
    const [mine, theirs] = await Promise.all([listen(owner), listen(member)])
    const home = await hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: config.guildId, type: 0, name: 'general' } })
    const other = await owner.json(`/client/guilds/${config.guildId}/channels`, { method: 'POST', json: { name: 'second' } })
    await hub.store.addBot('desk')
    await hub.store.addBot('studio')
    await hub.reload()
    const fleet = await hub.sessions.machines()
    expect(fleet.find(m => m.name === 'desk')?.online).toBe(false)
    expect((await owner.json('/client/state')).general_agent).toBeNull()
    const send = vi.spyOn(hub.events, 'send')
    const bind = async (machine: string, channelId: string) => {
      initHub(paths, { generalAgent: { machine, channelId } })
      await hub.reload()
    }
    await bind('desk', home.id)
    await bind('desk', home.id)
    expect(await hub.sessions.machines()).toEqual(fleet)
    expect((await owner.json('/client/state')).general_agent).toEqual({ machine: 'desk', channel_id: home.id })
    expect(send.mock.calls.filter(([t]) => t === 'GENERAL_AGENT_CHANGED')).toEqual([['GENERAL_AGENT_CHANGED', {}, { hubOwner: true }]])
    expect((await member.json('/client/state')).general_agent).toBeNull()
    await bind('studio', home.id)
    await bind('studio', other.id)
    expect((await owner.json('/client/state')).general_agent).toEqual({ machine: 'studio', channel_id: other.id })
    initHub(paths, { generalAgent: null })
    await hub.reload()
    await hub.reload()
    expect((await owner.json('/client/state')).general_agent).toBeNull()
    hub.events.send('TEST_END', {})
    await waitFor(() => [mine, theirs].every(frames => frames.some(e => e.t === 'TEST_END')))
    expect(mine.filter(e => e.t === 'GENERAL_AGENT_CHANGED').map(e => e.d)).toEqual([{}, {}, {}, {}])
    expect(theirs.some(e => e.t === 'GENERAL_AGENT_CHANGED')).toBe(false)
    expect(await hub.sessions.machines()).toEqual(fleet)
    expect((await hub.store.listBots()).map(b => b.machine).sort()).toEqual(['desk', 'studio'])
  } finally {
    for (const socket of sockets) socket.terminate()
    await t.cleanup()
  }
})

test('Home requires a listed text channel and a machine of its server, even when the configuration is stale', async () => {
  const t = await startTestHub({ extensions: [] })
  const { hub, config, paths } = t
  try {
    const owner = await pairedDevice(hub)
    const home = await hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: config.guildId, type: 0, name: 'general' } })
    for (const machine of ['desk', 'talk', 'admin', 'assistant']) await hub.store.addBot(machine)
    await hub.store.setBotUser('assistant', 'Helper', snowflake)
    const check = async (machine: string, channelId = home.id) => {
      initHub(paths, { generalAgent: { machine, channelId } })
      await hub.reload()
      return (await owner.json('/client/state')).general_agent
    }
    for (const machine of ['talk', 'admin', 'assistant', 'unknown']) expect(await check(machine)).toBeNull()
    expect(await check('desk', snowflake())).toBeNull()
    const category = await owner.json(`/client/guilds/${config.guildId}/channels`, { method: 'POST', json: { name: 'projects', type: 4 } })
    expect(await check('desk', category.id)).toBeNull()
    const hidden = await owner.json(`/client/guilds/${config.guildId}/channels`, { method: 'POST', json: { name: 'hidden' } })
    await owner.json('/client/fixtures', { method: 'PUT', json: { channel_id: hidden.id, fixture: true } })
    expect(await check('desk', hidden.id)).toBeNull()
    const other = await hub.store.addGuild('Elsewhere')
    await hub.store.setBotGuilds('desk', [other.id])
    expect(await check('desk')).toBeNull()
    await hub.store.setBotGuilds('desk', [config.guildId, other.id])
    const elsewhere = await owner.json(`/client/guilds/${other.id}/channels`, { method: 'POST', json: { name: 'general' } })
    expect(await check('desk', elsewhere.id)).toBeNull()
    expect(await check('desk')).toEqual({ machine: 'desk', channel_id: home.id })
    await hub.store.revokeBot('desk')
    expect(await check('desk')).toBeNull()
  } finally {
    await t.cleanup()
  }
})

test('a failed reload cannot publish the binding or swallow its successful retry', async () => {
  const t = await startTestHub({ extensions: [] })
  const { hub, paths } = t
  try {
    const sent = vi.spyOn(hub.events, 'send')
    const changed = () => sent.mock.calls.filter(([t]) => t === 'GENERAL_AGENT_CHANGED')
    initHub(paths, { generalAgent: { machine: 'desk', channelId: snowflake() } })
    vi.spyOn(hub.store, 'listDevices').mockRejectedValueOnce(new Error('interrupted'))
    await expect(hub.reload()).rejects.toThrow('interrupted')
    expect(hub.options.config.generalAgent).toBeFalsy()
    expect(changed()).toHaveLength(0)
    await Promise.all([hub.reload(), hub.reload()])
    expect(changed()).toHaveLength(1)
  } finally {
    await t.cleanup()
  }
})
