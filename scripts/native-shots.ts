// The demo hub (demo-hub.ts) for pictures and films of the native apps, which come from the apps
// themselves (Xipz, 20 Dec): a phone app in the iOS Simulator pairs to it (Max's native-shots-ios.sh,
// through an SSH forward to this machine). Nothing here reads your own hub.
//
//   node --import tsx scripts/native-shots.ts --serve [--only overview,thread] [--device iPad]
//
// Prints one JSON line: the private listener's ports, a pairing link, and the places to picture
// ([name, the app's address for it, text that says it has drawn, and a page script that opens what the
// picture shows there, or nothing]); runs until its input closes.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { startDemoHub } from './demo-hub.ts'

// --device: what the device that pairs is called, so its You bar names the device the picture is of.
const { values } = parseArgs({ options: { serve: { type: 'boolean' }, only: { type: 'string' }, device: { type: 'string', default: 'iPhone' } } })
if (!values.serve) throw new Error('usage: native-shots.ts --serve [--only overview,thread] [--device iPad]')
const only = values.only ? new Set(values.only.split(',')) : null

// The apps draw their own pages: the hub's web folder only has to exist.
const built = path.resolve(import.meta.dirname, '../web/dist')
const stub = fs.existsSync(built) ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-shots-web-'))
if (stub) fs.writeFileSync(path.join(stub, 'index.html'), '<!doctype html><title>hub</title>')
const demo = await startDemoHub(stub ?? built, { apps: true })
// You, as every picture shows you.
await demo.hub.twin.simulateUserUpdate({ userId: demo.owner, globalName: 'Sam' })

// The phone's channel list is a sheet over the open conversation, opened by its Channels button.
const openChannels = `[...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === 'Channels')?.click()`
// What needs you: Agents on its Waiting tab. Its button is under the channel list on a phone, in the bar on an iPad.
const openWaiting = `document.querySelector('.agents-button')?.click(); setTimeout(() => [...document.querySelectorAll('.agents-panel [role=tab]')].find((t) => t.textContent.startsWith('Waiting'))?.click(), 500)`
const shots: Array<[string, string, string, string?]> = [
  ['overview', `#/c/${demo.t1.id}`, 'Pushed, and added', openWaiting],
  ['thread', `#/c/${demo.t1.id}`, 'Pushed, and added'],
  ['question', `#/c/${demo.t2.id}`, 'How should old blog links'],
  ['admin', `#/c/${demo.adminChannel.id}`, 'Revoking it signs it out'],
  // The README's phone pictures (demo-screenshots.ts drew them in a browser): a session, and the channels over it.
  ['slow-shell', `#/c/${demo.t3.id}`, 'startup is now'],
  ['channels', `#/c/${demo.t3.id}`, 'startup is now', openChannels],
]
const listener = demo.hub.privateListener!
console.log(JSON.stringify({ port: listener.port, httpPort: listener.httpPort, link: await demo.pairLink(values.device!), shots: shots.filter(([name]) => !only || only.has(name)) }))
await new Promise((resolve) => process.stdin.on('end', resolve).on('close', resolve).resume())
await demo.stop()
if (stub) fs.rmSync(stub, { recursive: true, force: true })
process.exit(0)
