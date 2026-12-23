// What hangs on a guest's message beside its words (src/guests.ts): links that open files, and the message a board hangs on.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { TestDevice, pairedDevice, startTestHub } from './helpers.ts'
let t: any, owner: TestDevice, sam: TestDevice, id = '', thread = ''
const post = (where: string, content: string, more: object = {}) => owner.json(`/client/channels/${where}/messages`, { method: 'POST', json: { content, ...more } })
const upload = async (name: string) => { const form = new FormData(); form.append('file', new Blob(['words'], { type: 'text/plain' }), name); return (await owner.json('/client/uploads', { method: 'POST', body: form })).id as string }
beforeAll(async () => {
  t = await startTestHub(); t.config.guests = true; owner = await pairedDevice(t.hub)
  const channel = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'kimaki', type: 0 } })).id
  const first = (await post(channel, 'first')).id
  thread = (await owner.json(`/client/channels/${channel}/messages/${first}/threads`, { method: 'POST', json: { name: 'T' } })).id
  id = await t.hub.guests.make('sam', 'Sam'); await t.hub.store.setProfile(id, { tailscaleLogin: 'sam@example.org' }); await t.hub.refreshLogins()
  sam = new TestDevice(t.hub, { 'tailscale-user-login': 'sam@example.org' }); await sam.pair(await t.hub.store.createPairing('sam', { userId: id }))
  await t.hub.guests.add(id, [{ kind: 'thread', guildId: t.config.guildId, refs: [thread], items: [thread], from: null, files: true }])
}, 60_000)
afterAll(async () => { await t?.cleanup() })
test('no link in a text opens a file for anybody, however it is written', async () => {
  for (const name of ['plan.txt', 'plan (1).txt', "sam's plan.txt", 'a!*~b.txt']) {
    const file = await upload(name)
    const m = await post(thread, 'x', { attachmentIds: [file] })
    const url = m.attachments[0].url
    await post(thread, `see ${url} and [it](${url}) and <${url}> and ${JSON.stringify({ url }).replaceAll('/', '\\/')}`)
    const text = JSON.stringify((await sam.json(`/client/channels/${thread}/messages`)).messages)
    expect.soft([name, text.match(/hm=[0-9a-f]/g)?.length ?? 0]).toEqual([name, 0])
  }
})
test('the message that carries a board is not counted, is not the newest, and its file does not open', async () => {
  const last = await post(thread, 'last')
  const file = await upload('board.json')
  const c = await post(thread, '', { attachmentIds: [file] })
  const cols = (await t.hub.boards.db.execute('PRAGMA table_info(panels)')).rows
  const vals = cols.map((r: any) => r.name === 'thread' ? thread : r.name === 'message' ? c.id : r.name === 'attachment' ? file : r.type === 'INTEGER' ? 1 : 'x')
  await t.hub.boards.db.execute({ sql: `INSERT INTO panels (${cols.map((r: any) => r.name)}) VALUES (${cols.map(() => '?')})`, args: vals })
  const [row] = (await sam.json('/client/state')).threads
  const { messages } = await sam.json(`/client/channels/${thread}/messages`)
  expect.soft(messages.at(-1).id).toBe(last.id)
  expect.soft(row.last_message_id).toBe(last.id)
  expect.soft(row.message_count).toBe(messages.filter((m: any) => m.channel_id === thread).length)
  expect.soft((await sam.fetch(c.attachments[0].url.split('?')[0])).status).toBe(404)
})
