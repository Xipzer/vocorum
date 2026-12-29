// A bot whose connection is still being made is ended while its hub goes (offline-setup.ts): the library takes its own
// listener off and leaves the socket, and the error that comes then belonged to no test and held a whole round.
import { createRequire } from 'node:module'
import net from 'node:net'
import { once } from 'node:events'
import { expect, test } from 'vitest'

const { WebSocketShard } = createRequire(createRequire(import.meta.url).resolve('discord.js'))('@discordjs/ws')

test('a bot ended while it connects says nothing of the connection it gave up', async () => {
  // Takes the call and never answers it, as a hub that is on its way out.
  const hub = net.createServer().listen(0, '127.0.0.1')
  await once(hub, 'listening')
  const options = { version: '10', encoding: 'json', compression: null, handshakeTimeout: null, helloTimeout: null, readyTimeout: null, gatewayInformation: { url: `ws://127.0.0.1:${(hub.address() as net.AddressInfo).port}` } }
  const shard = new WebSocketShard({ options, retrieveSessionInfo: async () => null, updateSessionInfo: async () => {} }, 0)
  const thrown: unknown[] = []
  let closed = false
  const note = (error: unknown) => { thrown.push(error) }
  process.on('uncaughtException', note)
  try {
    const called = once(hub, 'connection') as Promise<[net.Socket]>
    void shard.connect().catch(() => {})
    const [line] = await called, given = shard.connection
    await shard.destroy()
    given.onclose = () => { closed = true }
    line.resetAndDestroy()
    // An error that nobody hears is thrown in place of the close.
    await expect.poll(() => closed || thrown.length > 0).toBe(true)
    expect(thrown).toEqual([])
  } finally {
    process.off('uncaughtException', note)
    hub.close()
  }
})
