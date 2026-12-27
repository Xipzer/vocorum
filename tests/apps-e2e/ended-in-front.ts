// An app that ends in his hands says so at its next start, once; one that ended behind another app does not (stay.rs).
//
//   node --import tsx tests/apps-e2e/ended-in-front.ts '<the Simulator app on the Mac>'

import { appOnMac, cleanIos, launchIos } from './ios.ts'
import { throwawayHub } from './hub.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const app = appOnMac(process.argv[2]), hub = await throwawayHub(), { port, httpPort } = hub.hub.privateListener!
const told = () => hub.hub.uiBundles.kept().filter((r) => r.status === 'crash').map((r) => r.reason)
const KILL = 'kill -ABRT $(xcrun simctl spawn "$udid" launchctl list | awk "/UIKitApplication:dev.xipz.vocorum/ {print \\$1}")'
let failed = 0
const check = (what: string, ok: boolean, more: unknown) => { console.log(ok ? 'pass' : 'FAIL', '', what, JSON.stringify(more)); if (!ok) failed++ }
try {
  let run = await launchIos({ app, link: await hub.pairLink('ended'), ports: [port, httpPort!] })
  await sleep(20_000)
  check('a first start says nothing', told().length === 0, told())
  run.sh(KILL)
  await sleep(2000)
  await run.stop()
  run = await launchIos({ app, link: '', ports: [] })
  await sleep(12_000)
  check('ended in front: told at the next start', told().length === 1 && /^ended in front; there for \d+ s at most$/.test(told()[0]!), told())
  run.sh('xcrun simctl launch "$udid" com.apple.Preferences >/dev/null')
  await sleep(4000)
  run.sh(`${KILL} || true`)
  await run.stop()
  run = await launchIos({ app, link: '', ports: [] })
  await sleep(12_000)
  check('ended behind another app: nothing', told().length === 1, told())
  await run.stop()
} finally {
  cleanIos()
  await hub.stop()
}
process.exit(failed ? 1 : 0)
