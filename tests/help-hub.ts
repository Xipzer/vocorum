// The made-up hub Help is tried on: the demo hub, with one thread whose agent works, tells its queue, sent a picture and says how full
// it is. Everybody and everything in it is invented.
import { startDemoHub, FOOTER } from '../scripts/demo-hub.ts'
import { shieldPng } from '../src/admin.ts'
import { waitFor } from './helpers.ts'

export async function startHelpHub(webDir?: string) {
  const demo = await startDemoHub(webDir), { hub, desk, vocorum, say, owner } = demo
  await hub.twin.simulateUserUpdate({ userId: owner, globalName: 'Sam' })
  const tell = (method: string, route: string, body: object) => fetch(`${hub.localUrl}/hub/${route}`, { method, headers: { authorization: `Bot ${desk.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  await tell('POST', 'hello', { features: ['delivery', 'delivery-add'] })
  await desk.guild.commands.set([...(await desk.guild.commands.fetch()).map((c) => c.toJSON() as { name: string; description: string }), { name: 'compact', description: 'Compact the session context' }])
  const s = await say(vocorum.id, 'Speed up the test suite')
  const busy = await vocorum.threads.create({ name: 'Speed up the test suite', startMessage: s.id })
  await busy.send({ content: 'Where the time goes, file by file:', files: [{ attachment: shieldPng(320), name: 'where-the-time-goes.png' }] })
  await busy.send(`Most of it goes to starting a new hub for every file.\n${FOOTER('2m 04s', 62)}`)
  await busy.send('-# ┣ read _tests/helpers.ts_')
  await busy.send('One hub for each worker would do. I am trying that now.')
  await busy.send('-# ┣ shell _pnpm test_')
  await waitFor(() => hub.sessions.summaryOf(busy.id)?.machine)
  let working = true, seq = 0, items: Array<{ id: string; messageId: string; queuedAt: number }> = []
  const types = setInterval(() => { if (working) void busy.sendTyping().catch(() => {}) }, 5000)
  await busy.sendTyping()
  const report = () => tell('PUT', `queues/${busy.id}`, { seq: ++seq, items, left: [], sleep: null })
  await report()
  // A job in the project's channel: the agent opens a thread for it and works.
  desk.bot.on('messageCreate', async (m) => {
    if (m.author.bot || m.channelId !== vocorum.id || working) return
    const t = await m.startThread({ name: m.content.slice(0, 40) })
    working = true
    await Promise.all([t.sendTyping(), busy.sendTyping()])
    await t.send('On it.')
  })
  desk.bot.on('raw' as never, ((p: { t: string; d: { id: string; author?: { bot?: boolean }; channel_id: string; delivery?: string; obligation?: { id: string; revision: number } } }) => {
    if (p.t !== 'MESSAGE_CREATE' || p.d.author?.bot || p.d.channel_id !== busy.id) return
    if (p.d.obligation) void tell('POST', `delivery/${p.d.obligation.id}/ack`, { messageId: p.d.id, threadId: p.d.channel_id, revision: p.d.obligation.revision, outcome: 'accepted' })
    if (p.d.delivery === 'queue') { items = [...items, { id: `m-${p.d.id}`, messageId: p.d.id, queuedAt: Date.now() }]; void report() }
  }) as never)
  return {
    ...demo, busy, tell,
    /** Whether its agent works. */
    work: (on: boolean) => { working = on; if (on) void busy.sendTyping() },
    clearQueue: () => { items = []; return report() },
    stop: async () => { clearInterval(types); await demo.stop() },
  }
}
