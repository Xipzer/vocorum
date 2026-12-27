// What asks Discord (src/discord/rest.ts): an import waits a Discord out, a check does not. `vocorum doctor` said nothing for
// more than two minutes on a computer that could not reach it.
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test } from 'vitest'
import { DiscordRest } from '../src/discord/rest.ts'

test('a check gives up on a Discord out of reach, on one that only fails and on one that never answers', async () => {
  const fails = http.createServer((_, res) => void res.writeHead(502).end()), hangs = http.createServer(() => {})
  await Promise.all([fails, hangs].map((s) => new Promise<void>((done) => s.listen(0, '127.0.0.1', done))))
  try {
    for (const port of [1, ...[fails, hangs].map((s) => (s.address() as AddressInfo).port)]) {
      const rest = new DiscordRest('x', `http://127.0.0.1:${port}`), began = performance.now()
      rest.within = 400
      expect((await rest.call('GET', '/users/@me')).status).toBe(0)
      expect(performance.now() - began).toBeLessThan(5000)
    }
  } finally { for (const s of [fails, hangs]) { s.closeAllConnections(); s.close() } }
})
