// After a restart the hub still knows which agents waited: one that waits no more takes the red number of a closed app down.

import { expect, test } from 'vitest'
import { loadConfig } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { appSocket } from './app-socket.ts'
import { startTestHub, waitFor } from './helpers.ts'

test('an agent that waits no more after a restart of the hub no longer counts in a closed app', async () => {
  const t = await startTestHub()
  let hub = t.hub
  try {
    const bot = await hub.store.addBot('desk')
    await hub.reload()
    const api = async (method: string, at: string, body: object) => {
      const answer = await fetch(`${hub.localUrl}/api/v10/${at}`, { method, headers: { authorization: `Bot ${bot.clientId}:${bot.secret}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      if (!answer.ok) throw new Error(`${at} ${answer.status}`)
      return (await answer.json()) as { id: string }
    }
    const device = (await hub.store.createDevice('desk', null, 'app')).id
    const connect = async () => {
      const app = await appSocket(hub, device)
      app.say('alerts.hello', { v: 1, badge: 1 })
      app.focus(null, false, { id: 'first', beside: 0, threads: [] })
      return app
    }
    const work = (await hub.twin.simulateChannelCreate({ guildId: t.config.guildId, name: 'work', type: 0 })).id
    let app = await connect()
    const thread = (await api('POST', `channels/${work}/threads`, { name: 'Pick', type: 11 })).id
    const ask = (await api('POST', `channels/${thread}/messages`, { content: 'Which one?', components: [{ type: 1, components: [{ type: 2, style: 2, label: 'Postgres', custom_id: 'a' }] }] })).id
    await waitFor(() => app.numbers.at(-1) === 1)
    await app.end()
    await hub.stop()
    t.hub = hub = new Hub({ paths: t.paths, config: loadConfig(t.paths)!, port: 0, webDir: `${t.paths.root}/web` })
    await hub.start()
    app = await connect()
    await waitFor(() => app.numbers.at(-1) === 1)
    // What its start still has to say is said by then.
    await new Promise((r) => setTimeout(r, 1500))
    await api('PATCH', `channels/${thread}/messages/${ask}`, { content: 'Postgres it is.', components: [] })
    await waitFor(() => app.numbers.at(-1) === 0)
    await app.end()
  } finally {
    await t.cleanup()
  }
}, 60_000)
