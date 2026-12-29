// The made-up hub Help is tried on: the demo hub, with one thread whose agent works, tells its queue, sent a picture and says how full
// it is. Everybody and everything in it is invented.
import { startDemoHub, FOOTER } from '../scripts/demo-hub.ts'
import zlib from 'node:zlib'
import { waitFor } from './helpers.ts'
import { kimakiModel } from './kimaki-model-bot.ts'

/** A picture an agent made: bars, the longest first. */
export function barsPng(bars: number[], w = 480, h = 260) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(zlib.crc32(body), body.length + 4)
    return out
  }
  const head = Buffer.alloc(13), rows = Buffer.alloc((w * 3 + 1) * h), row = h / (bars.length + 0.4)
  head.writeUInt32BE(w, 0)
  head.writeUInt32BE(h, 4)
  head.set([8, 2], 8)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const n = Math.floor(y / row - 0.2), lit = n >= 0 && n < bars.length && (y / row - 0.2) % 1 > 0.3 && x > 24 && x < 24 + (w - 48) * bars[n]!
    rows.set(lit ? (n ? [0x4e, 0x58, 0xb8] : [0x58, 0x65, 0xf2]) : [0x24, 0x25, 0x2b], y * (w * 3 + 1) + 1 + x * 3)
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

export async function startHelpHub(webDir?: string) {
  const demo = await startDemoHub(webDir), { hub, desk, vocorum, say, owner } = demo
  await hub.twin.simulateUserUpdate({ userId: owner, globalName: 'Sam' })
  const tell = (method: string, route: string, body: object, headers: Record<string, string> = {}) => fetch(`${hub.localUrl}/hub/${route}`, { method, headers: { authorization: `Bot ${desk.credential}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
  await tell('POST', 'hello', { features: ['delivery', 'delivery-add', 'voice-marks'] })
  await desk.guild.commands.set([...(await desk.guild.commands.fetch()).map((c) => c.toJSON() as { name: string; description: string }), { name: 'compact', description: 'Compact the session context' }, { name: 'login', description: 'Sign in to an AI plan, or add a key' }])
  await kimakiModel({ kimaki: vocorum, bot: desk.bot } as never)
  const s = await say(vocorum.id, 'Speed up the test suite')
  const busy = await vocorum.threads.create({ name: 'Speed up the test suite', startMessage: s.id })
  await busy.send({ content: 'Where the time goes, file by file:', files: [{ attachment: barsPng([1, 0.62, 0.41, 0.2, 0.12]), name: 'where-the-time-goes.png' }] })
  await busy.send('-# *using anthropic/claude-opus-5-5 high ⋅ build*')
  await busy.send(`Most of it goes to starting a new hub for every file.\n${FOOTER('2m 04s', 62)}`)
  await say(busy.id, 'Every test must still run, please')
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
  await hub.search.flush()
  return {
    ...demo, busy, tell,
    /** Whether its agent works. */
    work: (on: boolean) => { working = on; if (on) void busy.sendTyping() },
    clearQueue: () => { items = []; return report() },
    stop: async () => { clearInterval(types); await demo.stop() },
  }
}
