// A line to the hub that opens and then carries nothing (a train in a tunnel, behind a VPN): the app keeps trying, comes
// back by itself once the line is good, and says afterwards how it went. And a line that works stays as it is when the
// device says its network changed. A picture that was under way as the network changed comes over the new line. A line that
// is only full, so that everything on it comes seconds late, is not taken for a dead one. The app meets its hub through a relay here that can be told to go silent: on the
// hub's own ports of another address, since the hub answers only to its own port.
//
//   node --import tsx tests/apps-e2e/bad-line.ts <the app's program>       (Linux; part of run.ts as well)

import { execFileSync } from 'node:child_process'
import net from 'node:net'
import { pathToFileURL } from 'node:url'
import { AttachmentBuilder } from 'discord.js'
import { throwawayHub, type ThrowawayHub } from './hub.ts'
import { launchLinux } from './linux.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const ELSEWHERE = '127.0.0.2'
async function relay(port: number) {
  const open = new Set<net.Socket>()
  // Connections that carry nothing any more, while new ones do: the network they were made on is gone.
  const gone = new Set<net.Socket>()
  let silent = false, came = 0, left = Infinity
  // What comes from the hub stands in one queue for all connections, `late` ms at least, and leaves it at `rate` bytes a ms.
  let late = 0, rate = Infinity, free = 0
  const queue: Array<{ due: number; to: net.Socket; bytes: Buffer }> = []
  const drain = setInterval(() => { while (queue.length && queue[0]!.due <= Date.now()) { const { to, bytes } = queue.shift()!; to.write(bytes) } }, 5)
  const server = net.createServer((app) => {
    came++
    const hub = net.connect(port, '127.0.0.1')
    for (const [from, to] of [[app, hub], [hub, app]] as const) {
      from.on('data', (bytes) => {
        if (silent || gone.has(app)) return
        if (from === hub && (late || queue.length)) {
          free = Math.max(free, Date.now()) + bytes.length / rate
          queue.push({ due: free + late, to, bytes })
        } else to.write(bytes)
        if (from === hub && (left -= bytes.length) <= 0) {
          left = Infinity
          for (const s of open) gone.add(s)
        }
      })
      from.on('error', () => to.destroy()).on('close', () => to.destroy())
    }
    open.add(app)
    app.on('close', () => open.delete(app))
  })
  await new Promise<void>((resolve) => server.listen(port, ELSEWHERE, resolve))
  return {
    came: () => came,
    open: () => [...open],
    /** After so many more bytes from the hub, the connections there are now go silent for good. */
    leaveAfter(bytes: number) { left = bytes },
    left: () => gone.size > 0,
    /** Everything from the hub comes this late, and this many bytes a ms; with nothing said, at once. */
    full(ms = 0, bytes = Infinity) { [late, rate] = [ms, bytes] },
    // What is lost in the meantime stays lost: a connection from before does not come back.
    go(quiet: boolean) { if (silent && !quiet) for (const s of open) s.destroy(); silent = quiet },
    stop() { clearInterval(drain); for (const s of open) s.destroy(); server.close() },
  }
}

export async function badLine(hub: ThrowawayHub, app: string): Promise<string> {
  const { port, httpPort } = hub.hub.privateListener!
  const [line, setup] = [await relay(port), await relay(httpPort!)]
  const link = new URL(await hub.pairLink('bad line'))
  link.searchParams.set('a', ELSEWHERE)
  const run = await launchLinux({ app, link: link.href })
  try {
    const wait = async (what: string, ms: number, is: () => Promise<boolean>) => {
      const began = Date.now()
      while (!(await is().catch(() => false))) {
        if (Date.now() - began > ms) throw new Error(`${what}: not within ${ms / 1000} s; on screen: ${(await run.eval<string>('document.body.innerText').catch(String)).replace(/\s+/g, ' ').slice(0, 200)}`)
        await sleep(250)
      }
      return Date.now() - began
    }
    await wait('the channel list', 90_000, () => run.eval<boolean>(`Boolean(document.querySelector('.sidebar .channel'))`))
    const fresh = () => run.eval(`window.__TAURI_INTERNALS__.invoke('hub_fresh')`)
    const heard = async () => {
      const text = `line ${Date.now()}`
      await run.eval(`location.hash = '#/c/${hub.demo.kimaki.id}'`)
      await hub.demo.kimaki.send(text)
      return wait('a new message on screen', 40_000, () => run.eval<boolean>(`document.querySelector('.messages')?.innerText.includes(${JSON.stringify(text)}) ?? false`))
    }
    await heard()

    const before = line.open()
    for (let i = 0; i < 3; i++) {
      await fresh()
      await sleep(2_200)
    }
    // Requests may come and go on others; the event stream is the oldest and stays.
    if (!before.some((s) => line.open().includes(s))) throw new Error('a change of network ended every connection, on a line that works')
    await heard()

    const noise = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'nullsrc=s=1600x1200,geq=random(1)*255:128:128', '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'], { maxBuffer: 64e6 })
    const sent = await hub.demo.kimaki.send({ content: 'a picture', files: [new AttachmentBuilder(noise, { name: 'noise.png' })] })
    const at = new URL(sent.attachments.first()!.url)
    await sleep(3_000)
    line.leaveAfter(noise.length / 2)
    await run.eval(`(window.late = { began: Date.now() }, fetch(${JSON.stringify(`${at.pathname}${at.search}`)}, { cache: 'no-store' }).then(async (r) => { window.late = { ms: Date.now() - window.late.began, status: r.status, size: (await r.blob()).size } }), 1)`)
    await wait('half a picture', 10_000, async () => line.left())
    await fresh()
    await wait('the rest of a picture over the new line', 30_000, () => run.eval<boolean>(`'ms' in window.late`))
    const picture = await run.eval<{ ms: number; status: number; size: number }>('window.late')
    if (picture.status !== 200 || picture.size !== noise.length) throw new Error(`a picture cut by a change of network came as ${JSON.stringify(picture)}, not ${noise.length} bytes`)
    await heard()

    // 45 s for the picture: longer than a connection nobody asks over is kept.
    const stream = () => [...(hub.hub.events as unknown as { sockets: Map<unknown, unknown> }).sockets.keys()].at(-1)
    const [seen, held] = [line.came(), stream()]
    line.full(4_000, noise.length / 45_000)
    const ask = (name: string, url: string) => run.eval(`(window[${JSON.stringify(name)}] = {}, fetch(${JSON.stringify(url)}, { cache: 'no-store' }).then(async (r) => { window[${JSON.stringify(name)}] = { status: r.status, size: (await r.arrayBuffer()).byteLength } }), 0)`)
    const answer = async (name: string, ms: number) => {
      await wait(name, ms, () => run.eval<boolean>(`'status' in window[${JSON.stringify(name)}]`))
      return run.eval<{ status: number; size: number }>(`window[${JSON.stringify(name)}]`)
    }
    await ask('long', `${at.pathname}${at.search}`)
    await sleep(3_000)
    await fresh()
    await ask('early', `/client/channels/${hub.demo.kimaki.id}/messages?limit=5`)
    const early = await answer('early', 30_000)
    await sleep(33_000)
    await ask('later', `/client/channels/${hub.demo.kimaki.id}/messages?limit=5`)
    const [later, long] = [await answer('later', 30_000), await answer('long', 60_000)]
    if (early.status !== 200 || later.status !== 200 || long.size !== noise.length) throw new Error(`on a full line: ${JSON.stringify({ early, later, long })}`)
    // Until the first late byte the line is as silent as a dead one: a try or two for the stream beside it, and no more.
    if (line.came() > seen + 2) throw new Error(`${line.came() - seen} new connections beside a long answer that was still coming`)
    if (stream() !== held) throw new Error('the stream on a line that was only full was given up')
    line.full()

    line.go(true)
    const [came, began] = [line.came(), Date.now()]
    await fresh()
    await sleep(50_000)
    const tries = line.came() - came
    if (tries < 4) throw new Error(`${tries} tries in 50 s on a silent line: one of them hangs`)
    line.go(false)
    const back = await heard()
    const told = await (async () => {
      for (let i = 0; i < 40; i++) {
        const said = hub.hub.uiBundles.kept().find((r) => r.status === 'reconnected')
        if (said) return said.reason
        await sleep(250)
      }
      throw new Error('the hub did not hear of the outage')
    })()
    return `a long answer and two short ones over one connection that was 4 s late; a picture cut by a change of network there after ${(picture.ms / 1000).toFixed(1)} s; silent for ${Math.round((Date.now() - began - back) / 1000)} s, ${tries} connections tried, a message there ${(back / 1000).toFixed(1)} s after the line was good; told: ${told}`
  } finally {
    await run.stop()
    line.stop()
    setup.stop()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const hub = await throwawayHub()
  try {
    console.log(await badLine(hub, process.argv[2]!))
  } finally {
    await hub.stop()
  }
  process.exit(0)
}
