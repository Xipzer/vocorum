// Two whole hubs of two people over one made-up relay, who can be stopped and begun anew on the same data.
import { Hub } from '../src/hub.ts'
import { initHub } from '../src/config.ts'
import { TestDevice, forgetConnections, pairedDevice, startTestHub } from './helpers.ts'

export type Side = Awaited<ReturnType<typeof side>>
/** A hub that may connect. `name`: what its owner is called. */
export async function side(name: string, relay: string, dir: string) {
  const t = await startTestHub()
  await t.hub.twin.prisma.user.update({ where: { id: t.config.ownerUserId }, data: { globalName: name } })
  const s = {
    t, name, me: t.config.ownerUserId, device: null as unknown as TestDevice,
    get hub() { return t.hub },
    async on() {
      t.hub.options.config.connect = { relays: [relay] }
      t.hub.friends.program = async () => dir
      await t.hub.friends.start()
    },
    /** Its computer goes off, or the hub is restarted. */
    off: () => t.hub.stop(),
    async again() {
      t.hub = new Hub({ paths: t.paths, config: initHub(t.paths, {}), port: 0, webDir: `${t.paths.root}/web` })
      await t.hub.start()
      await forgetConnections()
      const { cookie } = s.device
      s.device = Object.assign(new TestDevice(t.hub), { cookie })
      await s.on()
    },
    friend: () => t.hub.friends.all()[0]!,
    async say(content: string, more: object = {}) {
      return (await t.hub.api.postMessage(t.hub.byHand, s.friend().channel, { content, ...more })).id
    },
    /** What stands in the chat, oldest first: who wrote it and its words. */
    async chat() {
      const rows = await t.hub.twin.prisma.message.findMany({ where: { channelId: s.friend().channel }, orderBy: [{ timestamp: 'asc' }, { id: 'asc' }] })
      return rows.map((m) => `${m.authorId === s.me ? 'me' : 'friend'}: ${m.content}`)
    },
  }
  await s.on()
  s.device = await pairedDevice(t.hub, `${name}-phone`)
  return s
}

export async function connected(relay: string, dir: string) {
  const sam = await side('Sam', relay, dir), robin = await side('Robin', relay, dir)
  const { link } = await sam.device.json('/client/friends/link', { method: 'POST', json: {} })
  await robin.device.json('/client/friends', { method: 'POST', json: { link } })
  return { sam, robin, link: link as string }
}
