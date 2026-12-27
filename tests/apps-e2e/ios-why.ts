// Why the app does not reach its hub, as the page of a real iPhone app hears it (x-vocorum-why, why.rs).
//
//   node --import tsx tests/apps-e2e/ios-why.ts '<the Simulator app on the Mac>'
//
// A Simulator is on the Mac's own network and asks nobody for the Local Network permission, so `offline`, `off-tailnet` and that
// permission refused need a real iPhone: flight mode; Tailscale off; the permission off, with a hub at an address of the home
// network. That last one has no word: neither `offline` nor `silent`.

import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { cleanIos, launchIos } from './ios.ts'
import { throwawayHub } from './hub.ts'
import { nobodyAt, WATCHES } from './why.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const mac = process.env['VOCORUM_E2E_MAC'] ?? 'mac'
const app = process.argv[2]!, hub = await throwawayHub(), { port, httpPort } = hub.hub.privateListener!
const ssh = (...args: string[]) => spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', ...args], { stdio: ['pipe', 'pipe', 'inherit'] })
// The hub as the Mac sees it; without this nothing listens there.
const forward = () => ssh('-o', 'ExitOnForwardFailure=yes', '-N', '-R', `127.0.0.1:${port}:127.0.0.1:${port}`, '-R', `127.0.0.1:${httpPort}:127.0.0.1:${httpPort}`, mac)
let way = forward(), failed = 0, asked = 0
try {
  await sleep(2500)
  const run = await launchIos({ app, link: await hub.pairLink('why'), ports: [] })
  const ask = async (expression: string) => {
    const n = ++asked, answer = await run.ask(n, `own\n(async () => (${expression}))().then((v) => ({ v }), (e) => ({ e: String(e) })).then((out) => fetch('/app/e2e/answer/${n}', { method: 'POST', body: JSON.stringify(out) }))`)
    if (answer === null) throw new Error(`the page did not answer: ${expression.slice(0, 80)}`)
    return (JSON.parse(answer) as { v?: unknown }).v
  }
  await sleep(20_000)
  await ask(WATCHES)
  /** After `settles` every answer is `is`. */
  const phase = async (what: string, settles: number, is: string) => {
    await sleep(settles)
    await ask('(window.heard.length = 0, 1)')
    await sleep(5_000)
    const said = [...new Set(((await ask('window.heard')) as [number, string][]).map(([, one]) => one))]
    const ok = said.length === 1 && said[0] === is
    if (!ok) failed++
    console.log(ok ? 'pass' : 'FAIL', '', what, JSON.stringify(said))
  }
  await phase('the hub is there', 0, '204')
  way.kill()
  await once(way, 'exit')
  await phase('nothing listens there', 4_000, '502 no-connection refused')
  const nobody = ssh(mac, 'python3', '-')
  nobody.stdin.end(nobodyAt('127.0.0.1', port, 25))
  await phase('nobody says a word', 15_000, '502 no-connection silent')
  await once(nobody, 'exit')
  way = forward()
  await phase('the hub is there again', 12_000, '204')
  await run.stop()
} finally {
  way.kill()
  cleanIos()
  await hub.stop()
}
process.exit(failed ? 1 : 0)
