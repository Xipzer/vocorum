// The app is started while its hub is away, then the hub comes: a message written after that is there without the page being loaded
// anew. Each time on the chats the device kept, and with none kept (only then does the page say that it can't reach the hub).
// A page that lost its line as it was closed too early passed this too: tests/line-start.browser.test.ts shows that one.
//
//   node --import tsx tests/apps-e2e/start-away.ts <linux|windows> <the app's program> [times]

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { initHub, loadConfig } from '../../src/config.ts'
import { Hub } from '../../src/hub.ts'
import { appPairLink } from '../../src/private-listener.ts'
import { startTestHub } from '../helpers.ts'
import type { AppRun } from './types.ts'

const [platform, app, times = '4'] = process.argv.slice(2)
if ((platform !== 'linux' && platform !== 'windows') || !app) throw new Error('start-away.ts <linux|windows> <app> [times]')
process.env['VOCORUM_E2E_EXE'] = app
const win = platform === 'windows' ? await import('./windows.ts') : null
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const t = await startTestHub()
await t.hub.stop()
initHub(t.paths, { privateListener: { address: '127.0.0.1', port: 0, httpPort: 0, names: ['hub.home.arpa'], allowedCidrs: ['127.0.0.0/8'] } })
let ports: { port: number; httpPort: number } | undefined
async function comes() {
  const config = loadConfig(t.paths)!
  // Back where the app knows it.
  const hub = new Hub({ paths: t.paths, config: { ...config, privateListener: { ...config.privateListener!, ...ports } }, port: 0, webDir: path.join(t.paths.root, 'web') })
  await hub.start()
  ports ??= { port: hub.privateListener!.port, httpPort: hub.privateListener!.httpPort! }
  return hub
}
let hub: Hub | undefined = await comes()
const goes = async () => { await hub?.stop(); hub = undefined }
const { guildId } = loadConfig(t.paths)!
const bot = await hub.store.addBot('desk')
await hub.reload()
const work = (await hub.twin.simulateChannelCreate({ guildId, name: 'work', type: 0 })).id
const post = async (content: string) => {
  const r = await fetch(`${hub!.localUrl}/api/v10/channels/${work}/messages`, { method: 'POST', headers: { authorization: `Bot ${bot.clientId}:${bot.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ content }) })
  assert.ok(r.ok, `the message: ${r.status}`)
}

let run: AppRun | undefined
const text = async () => (await run!.eval<string>(`document.body.innerText.replace(/\\s+/g, ' ')`)) ?? ''
async function until(what: string, is: (text: string) => boolean | Promise<boolean>, seconds: number) {
  let last = ''
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(200)) {
    const ok = await text().then((now) => is(last = now)).catch((e) => { last = String(e); return false })
    if (ok) return
  }
  throw new Error(`${what}: not within ${seconds} s. It says: ${last.slice(0, 400)}`)
}
const inWork = () => run!.eval<boolean>(`location.hash.endsWith('${work}') && Boolean(document.querySelector('.chat .composer textarea'))`)
const launch = async (link: string, profile?: string) => win ? win.launchWindows({ link, profile })
  : (await import('./linux.ts')).launchLinux({ app, link, profile, ...(profile ? { args: [] } : {}) })

let failed = 0
try {
  win?.prepareWindows()
  const link = appPairLink({ ...hub.privateListener!.config, ...ports! }, hub.privateListener!.files.caCert, await hub.store.createPairing('start-away'))!
  await win?.waitForEnrolment(link, hub.privateListener!.files.cert)
  run = await launch(link)
  await until('signed in', (now) => now.includes('work'), 60)
  for (let i = 0; i < Number(times) * 2; i++) {
    const kept = i % 2 === 0, name = `${kept ? 'on kept chats' : 'with none kept'} ${Math.floor(i / 2) + 1}`
    try {
      if (!hub) hub = await comes()
      await run.eval(`(location.hash = '#/c/${work}', 1)`)
      await until('the chat', inWork, 30)
      // Kept on the device by then.
      await sleep(7000)
      const { profile } = run
      await run.stop()
      await goes()
      if (!kept) fs.rmSync(path.join(profile!, 'webview'), { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
      run = await launch(link, profile)
      await until(kept ? 'the kept chat' : "Can't reach the hub", (now) => now.includes(kept ? 'Welcome to #work' : "Can't reach the hub"), 60)
      await run.eval('(window.sameLoad = 1)')
      await sleep(4000)
      hub = await comes()
      const back = Date.now()
      await until('the chat list', (now) => now.includes('work') && !now.includes("Can't reach the hub"), 60)
      await run.eval(`(location.hash = '#/c/${work}', 1)`)
      await until('the chat', inWork, 30)
      // What it asked as it opened has been answered: what comes now comes as an event.
      await sleep(5000)
      const words = `written after the hub came ${i}`, at = Date.now()
      await post(words)
      await until('the new message', (now) => now.includes(words), 30)
      assert.equal(await run.eval('window.sameLoad'), 1, 'the page was loaded anew')
      assert.ok(!(await text()).includes('Connecting to the hub'), 'it still says that it connects')
      console.log(`pass  ${name}: message there after ${Date.now() - at} ms, ${Math.round((at - back) / 1000)} s after the hub came`)
    } catch (e) {
      failed++
      console.log(`FAIL  ${name}: ${(e as Error).message.slice(0, 700)}`)
      // The next one begins from a page that is well.
      hub ??= await comes()
      const { profile } = run
      await run.stop()
      run = await launch(link, profile)
      await until('signed in again', (now) => now.includes('work') && !now.includes('Connecting to the hub'), 60)
    }
  }
} finally {
  await run?.stop().catch(() => {})
  win?.cleanWindows()
  await goes()
  await t.cleanup().catch(() => {})
}
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
