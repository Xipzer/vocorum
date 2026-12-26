// How soon the hub's events are there again once the line carries something again, in a real app (Linux). The app meets its hub
// through a relay on the hub's own ports of another address; while the line is gone it takes every connection and carries
// nothing, and those made then stay without an answer for good, as after lost packets.
//
//   node --import tsx tests/apps-e2e/line-back.ts <the app's program> [times] [asks|alone|refused] [hidden]
//
// asks: the page puts small questions one after another meanwhile, as it does while the line is down. refused: the hub no longer
// knows the device; how often the app comes back to it within 40 s.

import net from 'node:net'
import { throwawayHub } from './hub.ts'
import { launchLinux } from './linux.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const [app, times = '10', page = 'asks', seen = ''] = process.argv.slice(2)
const ELSEWHERE = '127.0.0.2'

async function relay(port: number) {
  const open = new Set<net.Socket>()
  let carries = true
  let came = 0, bytes = 0
  const server = net.createServer((from) => {
    came++
    const hub = net.connect(port, '127.0.0.1')
    const lost = !carries
    if (lost) hub.destroy()
    for (const [a, b] of [[from, hub], [hub, from]] as const) {
      a.on('data', (part) => { bytes += part.length; if (!lost && carries) b.write(part) })
      a.on('error', () => {}).on('close', () => { if (!lost) b.destroy() })
    }
    open.add(from)
    from.on('close', () => open.delete(from))
  })
  await new Promise<void>((resolve) => server.listen(port, ELSEWHERE, resolve))
  return {
    count: () => ({ came, bytes }),
    goes() { carries = false; for (const s of open) s.resetAndDestroy() },
    comes() { carries = true },
    stop() { for (const s of open) s.destroy(); server.close() },
  }
}

const hub = await throwawayHub()
const { port, httpPort } = hub.hub.privateListener!
const [line, setup] = [await relay(port), await relay(httpPort!)]
const link = new URL(await hub.pairLink('line back'))
link.searchParams.set('a', ELSEWHERE)
const run = await launchLinux({ app: app!, link: link.href })
const streams = () => (hub.hub.events as unknown as { sockets: Map<unknown, unknown> }).sockets.size
const until = async (what: string, ms: number, is: () => boolean | Promise<boolean>, step = 5) => {
  const began = performance.now()
  while (!(await is())) {
    if (performance.now() - began > ms) throw new Error(`${what}: not within ${ms / 1000} s`)
    await sleep(step)
  }
  return performance.now() - began
}
try {
  await until('the channel list', 90_000, () => run.eval<boolean>(`Boolean(document.querySelector('.sidebar .channel'))`).catch(() => false), 500)
  if (seen === 'hidden') await run.eval(`window.__TAURI_INTERNALS__.invoke('set_focus', { focus: { channel_id: null, visible: false } })`)
  if (page === 'asks') {
    await run.eval(`(window.down = false, (async () => { for (;;) {
      if (window.down) await Promise.race([fetch('/client/auth/status?n=' + Math.random(), { cache: 'no-store' }).catch(() => {}), new Promise((r) => setTimeout(r, 400))])
      await new Promise((r) => setTimeout(r, 100))
    } })(), 1)`)
  }
  if (page === 'refused') {
    await hub.hub.store.revokeDevice('line back')
    line.goes()
    line.comes()
    const at: string[] = [], began = performance.now()
    for (let was = line.count().came; performance.now() - began < 40_000; await sleep(20)) {
      const { came } = line.count()
      if (came > was) at.push(`${((performance.now() - began) / 1000).toFixed(1)} s: ${came - was}`)
      was = came
    }
    console.log(`refused; new connections: ${at.join(', ')}`)
  } else {
    const took: number[] = [], cost: string[] = [], most: number[] = []
    for (let i = 0; i < Number(times); i++) {
      await sleep(3_000)
      line.goes()
      await until('the stream is lost', 5_000, () => streams() === 0)
      await run.eval(`(window.down = true, 1)`)
      const [before, gone] = [line.count(), 4_000 + ((i * 1_370) % 9_000)]
      await sleep(gone)
      const spent = line.count()
      cost.push(`${spent.came - before.came} connections, ${spent.bytes - before.bytes} bytes in ${(gone / 1000).toFixed(1)} s`)
      line.comes()
      took.push(Math.round(await until('the stream', 40_000, () => streams() > 0, 2)))
      let two = 0
      for (let t = performance.now(); performance.now() - t < 2_000; await sleep(2)) if (streams() > 1) two += 2
      most.push(two)
      await run.eval(`(window.down = false, 1)`)
    }
    const sorted = [...took].sort((a, b) => a - b)
    console.log(JSON.stringify({ page, seen, ms: took, middle: sorted[Math.floor(sorted.length / 2)], worst: sorted.at(-1), twoStreamsMs: most }))
    console.log(cost.join('\n'))
  }
} finally {
  await run.stop()
  line.stop()
  setup.stop()
  await hub.stop()
}
process.exit(0)
