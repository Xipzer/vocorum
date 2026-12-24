// A line to the hub that opens and then carries nothing (a train in a tunnel, behind a VPN): the app keeps trying, comes
// back by itself once the line is good, and says afterwards how it went. And a line that works stays as it is when the
// device says its network changed. The app meets its hub through a relay here that can be told to go silent: on the
// hub's own ports of another address, since the hub answers only to its own port.
//
//   node --import tsx tests/apps-e2e/bad-line.ts <the app's program>       (Linux; part of run.ts as well)

import net from 'node:net'
import { pathToFileURL } from 'node:url'
import { throwawayHub, type ThrowawayHub } from './hub.ts'
import { launchLinux } from './linux.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const ELSEWHERE = '127.0.0.2'
async function relay(port: number) {
  const open = new Set<net.Socket>()
  let silent = false, came = 0
  const server = net.createServer((app) => {
    came++
    const hub = net.connect(port, '127.0.0.1')
    for (const [from, to] of [[app, hub], [hub, app]] as const) {
      from.on('data', (bytes) => { if (!silent) to.write(bytes) })
      from.on('error', () => to.destroy()).on('close', () => to.destroy())
    }
    open.add(app)
    app.on('close', () => open.delete(app))
  })
  await new Promise<void>((resolve) => server.listen(port, ELSEWHERE, resolve))
  return {
    came: () => came,
    open: () => [...open],
    // What is lost in the meantime stays lost: a connection from before does not come back.
    go(quiet: boolean) { if (silent && !quiet) for (const s of open) s.destroy(); silent = quiet },
    stop() { for (const s of open) s.destroy(); server.close() },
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
    return `silent for ${Math.round((Date.now() - began - back) / 1000)} s, ${tries} connections tried, a message there ${(back / 1000).toFixed(1)} s after the line was good; told: ${told}`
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
