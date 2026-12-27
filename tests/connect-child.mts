// One hub of connect-kill.test.ts in a process of its own, so that it can be killed: node --import tsx connect-child.mts <folder> <relay> <program>
import { initHub, hubPaths } from '../src/config.ts'
import { Hub } from '../src/hub.ts'

const [root, relay, dir] = process.argv.slice(2) as [string, string, string]
const paths = hubPaths(root), hub = new Hub({ paths, config: initHub(paths, { tailscaleLogin: null }), port: 0, webDir: `${root}/web` })
await hub.start()
hub.options.config.connect = { relays: [relay] }
hub.friends.program = async () => dir
await hub.friends.start()
const me = hub.options.config.ownerUserId, post = (pathname: string, json: object) => {
  const req = Object.assign((async function* () { yield Buffer.from(JSON.stringify(json)) })(), { method: 'POST', headers: { 'content-type': 'application/json' } })
  return hub.friends.handleClient(req as never, pathname, hub.byHand)
}
const chat = async (mine: boolean) => {
  const f = hub.friends.all()[0]!
  return (await hub.twin.prisma.message.findMany({ where: { channelId: f.channel, authorId: mine ? me : f.id }, orderBy: [{ timestamp: 'asc' }, { id: 'asc' }] })).map((m) => m.content)
}
let writing = 0
process.on('message', async (m: { n: number; op: string; link?: string; to?: number }) => {
  const say = (value: unknown) => process.send!({ n: m.n, value })
  try {
    if (m.op === 'link') say(await post('/client/friends/link', {}))
    else if (m.op === 'yes') say(await post('/client/friends', { link: m.link }))
    else if (m.op === 'chat') say({ mine: await chat(true), theirs: await chat(false), waiting: (await hub.friends.box.waiting(hub.friends.all()[0]!)).length })
    else if (m.op === 'write') {
      say(++writing)
      for (let i = (await chat(true)).length + 1; i <= m.to!; i++) await hub.api.postMessage(hub.byHand, hub.friends.all()[0]!.channel, { content: `number ${i}` })
    }
  } catch (error) { process.send!({ n: m.n, error: String(error) }) }
})
process.on('disconnect', () => process.exit())
process.send!({ n: 0 })
