// An open app hears when Talk is set up or taken away: whether a thread can be talked to is part of its state.
import { expect, test } from 'vitest'
import WebSocket from 'ws'
import { snowflake } from '../src/config.ts'
import { memberDevice, pairedDevice, startTestHub, type TestDevice, waitFor } from './helpers.ts'

test('everybody with an open app is told once when Talk comes and once when it goes', async () => {
  const t = await startTestHub({ extensions: [] })
  const { hub } = t
  const sockets: WebSocket[] = []
  const listen = async (device: TestDevice) => {
    const socket = new WebSocket(hub.localUrl.replace('http:', 'ws:') + '/client/events', { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': device.tailscaleLogin } })
    sockets.push(socket)
    const events: Array<{ t: string; d: { user_id?: string | null } }> = []
    socket.on('message', (raw) => events.push(JSON.parse(String(raw))))
    await waitFor(() => events.some((e) => e.t === 'HELLO'))
    return events
  }
  try {
    const owner = await pairedDevice(hub), { device: member } = await memberDevice(hub, 'reader')
    const heard = await Promise.all([listen(owner), listen(member)])
    const told: Array<string | null> = []
    const offered = async () => {
      // A reload that changes nothing of it says nothing.
      await hub.reload()
      await hub.reload()
      const { talk } = await owner.json('/client/state') as { talk: string | null }
      told.push(talk)
      for (const events of heard) await expect.poll(() => events.filter((e) => e.t === 'TALK_BOT').map((e) => e.d.user_id)).toEqual(told)
      return talk
    }
    await hub.store.addBot('talk')
    await hub.store.setBotUser('talk', 'Talk', snowflake)
    const bot = await offered()
    expect(bot).toMatch(/^\d+$/)
    await hub.store.revokeBot('talk')
    expect(await offered()).toBeNull()
    await hub.store.addBot('talk')
    expect(await offered()).toBe(bot)
  } finally {
    for (const socket of sockets) socket.terminate()
    await t.cleanup()
  }
})
