// Whether the hub has an agent: one answer of the hub's, which a computer that is away for a moment
// does not change.

import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { Client, GatewayIntentBits } from 'discord.js'
import { initHub } from '../src/config.ts'
import { memberDevice, pairedDevice, startTestHub } from './helpers.ts'

test.skipIf(process.platform !== 'linux')('the app opens at once also where OpenCode takes long to say its version', async () => {
  const t = await startTestHub()
  const before = process.env['PATH']
  const bin = path.join(t.paths.root, 'bin')
  fs.mkdirSync(bin)
  const kimaki = path.join(t.paths.root, 'kimaki/node_modules/kimaki/dist')
  fs.mkdirSync(kimaki, { recursive: true })
  fs.writeFileSync(path.join(kimaki, 'cli.js'), '')
  fs.writeFileSync(path.join(bin, 'opencode'), '#!/bin/sh\nsleep 3\necho 2.6.6\n', { mode: 0o755 })
  try {
    const owner = await pairedDevice(t.hub)
    process.env['PATH'] = `${bin}:${before}`
    const from = performance.now()
    expect((await owner.json('/client/state') as { agent: string }).agent).toBe('none')
    expect(performance.now() - from).toBeLessThan(2000)
    expect((await owner.json('/client/setup/machine') as { needs: unknown }).needs).toBeNull()
  } finally {
    process.env['PATH'] = before
    await t.cleanup()
  }
}, 30_000)

test('none until there is a computer; then connected or away, never none again', async () => {
  const t = await startTestHub()
  let bot: Client | undefined
  try {
    const owner = await pairedDevice(t.hub)
    const { device: friend } = await memberDevice(t.hub, 'robin')
    // The same to both.
    const says = async () => {
      const [a, b] = await Promise.all([owner, friend].map(async (d) => ((await d.json('/client/state')) as { agent: string }).agent))
      expect(b).toBe(a)
      return a
    }
    const told: string[] = []
    const send = t.hub.events.send.bind(t.hub.events)
    t.hub.events.send = (type, data, ...rest) => { if (type === 'HOME_AGENT') told.push((data as { agent: string }).agent); return send(type, data, ...rest) }
    expect(await says()).toBe('none')
    // What the app asks for next comes with it, to the owner alone: nothing in a chat moves when it is asked.
    const comes = async (d: typeof owner) => ((await d.json('/client/state')) as { local_machine?: unknown }).local_machine
    if (process.platform === 'linux') expect(await comes(owner)).toEqual(await owner.json('/client/setup/machine'))
    expect(await comes(friend)).toBeUndefined()

    // This computer is being connected, or that stopped half-way.
    const progress = path.join(t.paths.root, 'connect.json')
    fs.writeFileSync(progress, JSON.stringify({ machine: 'desk', stage: 'failed', failed: 'start', at: new Date().toISOString() }))
    expect(await says()).toBe('setup')

    const minted = await t.hub.store.addBot('laptop')
    await t.hub.reload()
    expect(await says()).toBe('away')
    expect(await comes(owner)).toBeUndefined()
    const connect = async () => {
      bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api`, retries: 0 } })
      const on = new Promise((resolve) => bot!.once('clientReady', resolve))
      await bot.login(`${minted.clientId}:${minted.secret}`)
      await on
    }
    await connect()
    expect(await says()).toBe('connected')
    // It restarts, or the hub did.
    await bot!.destroy()
    await expect.poll(says).toBe('away')
    expect((await t.hub.sessions.computers()).states).toEqual({ laptop: 'away', desk: 'setup' })
    // Home's agent with a name of its own is an agent too, also before its Kimaki has said hello.
    await t.hub.store.addBot('desk')
    await t.hub.store.setBotUser('desk', 'Helper', () => '1575100000000000901')
    // Its try did not say so, but it answers in Home since.
    initHub(t.paths, { generalAgent: { machine: 'desk', channelId: '1' } })
    await t.hub.reload()
    expect((await t.hub.sessions.computers()).states).toEqual({ laptop: 'away', desk: 'away' })
    await expect.poll(() => told.at(-1)).toBe('away')
    expect(told).not.toContain('none')
  } finally {
    await bot?.destroy()
    await t.cleanup()
  }
}, 60_000)
