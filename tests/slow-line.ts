// A line as a phone has it, between a page and the test hub: so many bytes a second for everything together, a way that
// takes its time, stretches where nothing comes (a lost packet holds what is behind it), and a cut.
import net from 'node:net'

const GOOD = { rate: 100_000_000, delay: 0, loss: 0 }
export type SlowLine = Awaited<ReturnType<typeof slowLine>>

/** `rate`: bytes a second towards the page. `delay`: ms there and back. `loss`: share of the pieces that come 3 delays late. */
export async function slowLine(port: number, weak: { rate: number; delay: number; loss?: number }) {
  // Good until it is said to be weak: the app itself loads before.
  let { rate, delay, loss } = GOOD
  const PIECE = 1400
  const open = new Set<net.Socket>()
  let cut = false, free = 0, sent = 0, seed = 1
  const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const server = net.createServer((near) => {
    if (cut) return void near.destroy()
    const far = net.connect(port, '127.0.0.1')
    for (const s of [near, far]) {
      s.setNoDelay(true)
      open.add(s)
      s.on('error', () => {}).on('close', () => { open.delete(s); near.destroy(); far.destroy() })
    }
    near.on('data', (data) => setTimeout(() => far.write(data), delay / 2))
    // What is behind a late piece on the same connection waits for it.
    let last = 0
    // Two timers for the same moment may go off either way round: what goes next is what came first.
    const queue: Buffer[] = []
    far.on('data', (data) => {
      far.pause()
      const pieces = Math.ceil(data.length / PIECE)
      const now = Date.now()
      free = Math.max(free, now) + (data.length / rate) * 1000
      const late = Array.from({ length: pieces }, chance).some((x) => x < loss) ? delay * 3 : 0
      last = Math.max(last, free + delay / 2 + late)
      queue.push(data)
      setTimeout(() => { const next = queue.shift()!; sent += next.length; near.write(next) }, last - now)
      // No more is taken than the line can hold: a quarter of a second.
      setTimeout(() => far.resume(), Math.max(0, free - now - 250))
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const drop = () => { for (const s of open) s.destroy() }
  return {
    port: (server.address() as net.AddressInfo).port,
    /** Bytes that came to the page so far. */
    sent: () => sent,
    cut() { cut = true; drop() },
    mend() { cut = false },
    weak() { ({ rate, delay, loss = 0 } = weak) },
    good() { ({ rate, delay, loss } = GOOD) },
    async stop() { drop(); await new Promise((done) => server.close(done)) },
  }
}
