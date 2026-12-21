// Linux: a run of the app under the driver leaves nothing running once it is stopped (linux.ts).
//
//   node --import tsx tests/apps-e2e/linux-leftovers.ts --app <AppImage>    exit 1 if anything is left
//
// Every process a run starts is new: the driver pair, its D-Bus session and accessibility bus, the
// app and WebKit's. Any of them still there two seconds after stop() is a leftover.
import fs from 'node:fs'
import { parseArgs } from 'node:util'

const { values: args } = parseArgs({ options: { app: { type: 'string' } } })
if (!args.app) throw new Error('--app <AppImage>')
const { throwawayHub } = await import('./hub.ts')
const { launchLinux, startLinuxHidden } = await import('./linux.ts')

const KINDS = /^(tauri-driver|WebKitWebDriver|dbus-run-sessio|dbus-daemon|dbus-monitor|at-spi-bus-laun|at-spi2-registr|vocorum-app|WebKitNetworkPr|WebKitWebProces)$/
const ours = () => new Map(fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)).flatMap((pid) => {
  try {
    const comm = fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim()
    return KINDS.test(comm) ? [[pid, comm] as const] : []
  } catch { return [] }
}))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const t = await throwawayHub()
const before = ours()
let failed = false
const left = (what: string) => {
  const now = [...ours()].filter(([pid]) => !before.has(pid)).map(([, comm]) => comm)
  console.log(`${now.length ? 'FAIL' : 'ok'}  ${what}${now.length ? `: left running ${[...new Set(now)].map((c) => `${c} x${now.filter((x) => x === c).length}`).join(', ')}` : ''}`)
  failed ||= now.length > 0
}
try {
  const run = await launchLinux({ app: args.app, link: await t.pairLink('leftovers') })
  await run.eval('1')
  await run.stop()
  await sleep(2000)
  left('a run under the driver')
  const hidden = await startLinuxHidden({ app: args.app, profile: run.profile ?? `${run.dir}/profile` })
  await hidden.stop()
  await sleep(2000)
  left('a run in the background')
  fs.rmSync(run.dir, { recursive: true, force: true })
} finally {
  await t.stop()
}
process.exit(failed ? 1 : 0)
