// The hub's computer is gone and another one takes over (R046): the app goes there by itself, with what was sent
// meanwhile, once; the first one coming back as it was does not call it back; the first in charge again does. Two hubs
// in processes of their own, on the same port of two addresses, the second started from a copy of the first's folder.
//
//   node --import tsx tests/apps-e2e/two-hubs.ts <the app's program>       (Linux; part of run.ts as well)

import { fork, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Charge } from '../../src/charge.ts'
import { hubPaths, initHub, loadConfig } from '../../src/config.ts'
import { OWNER_FILE } from '../../src/folder-owner.ts'
import { Hub } from '../../src/hub.ts'
import { choose } from '../../src/night-copy.ts'
import { appPairLink } from '../../src/private-listener.ts'
import { launchLinux } from './linux.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
// Not 127.0.0.1: every hub answers there too, for the apps on its own computer.
const FIRST = '127.0.0.2', SECOND = '127.0.0.3'

// What the other computers' program writes (charge.ts): this hub is the one in charge, by this number.
function permit(root: string, epoch: number, other = false) {
  const folder = path.join(root, 'charge'), file = path.join(folder, 'permit.json')
  fs.writeFileSync(`${file}.new`, JSON.stringify(other ? { why: 'other', holder: 'the other', epoch, lasts: 90, began: null } : { why: 'yes', epoch, lasts: 3600, began: new Charge(folder).now() }))
  fs.renameSync(`${file}.new`, file)
}

async function freePort() {
  const server = net.createServer()
  await new Promise<void>((resolve) => server.listen(0, FIRST, resolve))
  const { port } = server.address() as net.AddressInfo
  await new Promise((resolve) => server.close(resolve))
  return port
}

async function serve(root: string) {
  const paths = hubPaths(root)
  const hub = new Hub({ paths, config: loadConfig(paths)!, port: 0, webDir: path.join(root, 'web') })
  await hub.start()
  process.on('message', async ({ id, ask, text }: { id: number; ask: 'link' | 'post' | 'count'; text: string }) => {
    const { channel, token } = JSON.parse(fs.readFileSync(path.join(root, 'test.json'), 'utf8')) as { channel: string; token: string }
    const listener = hub.privateListener!
    const answer = ask === 'link' ? appPairLink({ ...listener.config, port: listener.port, httpPort: listener.httpPort }, listener.files.caCert, await hub.store.createPairing('two hubs'))
      : ask === 'count' ? await hub.twin.prisma.message.count({ where: { channelId: channel, content: text } })
      : (await fetch(`${hub.localUrl}/api/v10/channels/${channel}/messages`, { method: 'POST', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ content: text }) })).status
    process.send!({ id, answer })
  })
  process.send!({ ready: true })
}

function start(root: string) {
  const child: ChildProcess = fork(fileURLToPath(import.meta.url), ['--hub', root], { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  let last = 0
  const ready = new Promise<void>((resolve, reject) => {
    child.once('message', () => resolve())
    child.once('exit', (code) => reject(new Error(`the hub in ${path.basename(root)} ended: ${code}`)))
  })
  return {
    ready,
    ask: <T>(ask: string, text = '') => new Promise<T>((resolve) => {
      const id = ++last
      const hear = (m: { id?: number; answer?: T }) => { if (m.id === id) { child.off('message', hear); resolve(m.answer as T) } }
      child.on('message', hear)
      child.send({ id, ask, text })
    }),
    // As a computer that lost its power.
    async gone() {
      const ended = new Promise((resolve) => child.once('exit', resolve))
      if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await ended }
    },
  }
}

export async function twoHubs(app: string): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-two-hubs-'))
  const [one, two] = [path.join(dir, 'first'), path.join(dir, 'second')]
  const [port, httpPort] = [await freePort(), await freePort()]
  const others = [FIRST, SECOND].map((address) => ({ address, port }))
  // The second computer: the same hub at its own address.
  const at = (root: string, address: string) => {
    const paths = hubPaths(root), config = loadConfig(paths)!
    fs.writeFileSync(paths.config, JSON.stringify({ ...config, privateListener: { ...config.privateListener!, address } }))
    fs.writeFileSync(path.join(root, 'in-charge.json'), JSON.stringify({ folder: path.join(root, 'charge'), others }))
  }
  const running: Array<ReturnType<typeof start>> = []
  const started = async (root: string) => {
    const hub = start(root)
    running.push(hub)
    await hub.ready
    return hub
  }
  let run: Awaited<ReturnType<typeof launchLinux>> | null = null
  try {
    const paths = hubPaths(one)
    const config = initHub(paths, { privateListener: { address: FIRST, port, httpPort, names: ['hub.home.arpa'], allowedCidrs: ['127.0.0.0/8'] } })
    choose(paths, 'off') // as in startTestHub
    fs.mkdirSync(path.join(one, 'web'))
    const made = new Hub({ paths, config, port: 0, webDir: path.join(one, 'web') })
    await made.start()
    const bot = await made.store.addBot('desk')
    await made.reload()
    const channel = (await made.twin.simulateChannelCreate({ guildId: config.guildId, name: 'work', type: 0 })).id
    fs.writeFileSync(path.join(one, 'test.json'), JSON.stringify({ channel, token: `${bot.clientId}:${bot.secret}` }))
    await made.stop()
    fs.mkdirSync(path.join(one, 'charge'))
    at(one, FIRST)
    permit(one, 1)

    const first = await started(one)
    const page = (run = await launchLinux({ app, link: await first.ask<string>('link') }))
    const wait = async (what: string, seconds: number, is: () => Promise<boolean>) => {
      const began = Date.now()
      while (!(await is().catch(() => false))) {
        if (Date.now() - began > seconds * 1000) throw new Error(`${what}: not within ${seconds} s; on screen: ${(await page.eval<string>('document.body.innerText').catch(String)).replace(/\s+/g, ' ').slice(-300)}`)
        await sleep(250)
      }
      return (Date.now() - began) / 1000
    }
    const shows = (text: string) => page.eval<boolean>(`document.querySelector('.messages')?.innerText.includes(${JSON.stringify(text)}) ?? false`)
    const send = async (text: string) => page.eval(`(() => {
      const box = document.querySelector('.chat .composer textarea')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, ${JSON.stringify(text)})
      box.dispatchEvent(new Event('input', { bubbles: true }))
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }))
    })()`)
    // Kept by the app for good: where it goes after a restart too.
    const profile = path.join(page.profile!, 'config')
    const address = () => (JSON.parse(fs.readFileSync(path.join(profile, 'hub.json'), 'utf8')) as { address: string }).address
    const known = () => JSON.parse(fs.readFileSync(path.join(profile, 'elsewhere.json'), 'utf8')) as { epoch: number; others: unknown[] }

    await wait('the channel list', 90, () => page.eval<boolean>(`Boolean(document.querySelector('.sidebar .channel'))`))
    await page.eval(`location.hash = '#/c/${channel}'`)
    await wait('the chat', 20, () => page.eval<boolean>(`document.querySelector('.chat .composer textarea')?.placeholder === 'Message #work'`))
    await first.ask('post', 'from the first')
    await wait('a message of the first hub', 20, () => shows('from the first'))
    await wait('the other address learned', 30, async () => known().others.length === 2)

    // The first computer is gone; the second begins from the newest copy a while later.
    await first.gone()
    fs.cpSync(one, two, { recursive: true })
    await send('written while no hub was there')
    await sleep(6_000)
    at(two, SECOND)
    permit(two, 2)
    const second = await started(two)
    const there = await wait('the app at the second hub', 60, async () => address() === SECOND)
    await wait('what was sent meanwhile', 40, async () => (await second.ask<number>('count', 'written while no hub was there')) > 0)
    await second.ask('post', 'from the second')
    await wait('a message of the second hub', 30, () => shows('from the second'))

    // The first comes back as it was: nobody told it that it is not in charge. And then the second is gone too.
    const old = await started(one)
    await sleep(5_000)
    if (address() !== SECOND) throw new Error('the app left the hub in charge for an old one')
    await second.gone()
    await sleep(25_000)
    if (address() !== SECOND) throw new Error('the app went to a hub with an older number')
    if ((await old.ask<number>('count', 'written while no hub was there')) !== 0) throw new Error('something was written to the old hub')

    // In charge again, from the second's newest copy.
    await old.gone()
    fs.rmSync(one, { recursive: true })
    fs.cpSync(two, one, { recursive: true })
    at(one, FIRST)
    permit(one, 3)
    const again = await started(one)
    const back = await wait('the app back at the first hub', 60, async () => address() === FIRST)
    await again.ask('post', 'from the first again')
    await wait('a message of the first hub again', 30, () => shows('from the first again'))
    await send('sent at the first again')
    await wait('a message sent there', 30, async () => (await again.ask<number>('count', 'sent at the first again')) === 1)
    const times = await again.ask<number>('count', 'written while no hub was there')
    if (times !== 1) throw new Error(`what was sent without a hub is there ${times} times`)

    // It loses its charge while the line to it holds: what he sends then is refused there, and sends the app over.
    fs.rmSync(two, { recursive: true })
    fs.cpSync(one, two, { recursive: true })
    // Copied from a hub that runs: its hold on the folder is not the copy's.
    fs.rmSync(path.join(two, OWNER_FILE))
    at(two, SECOND)
    // It takes over a while after the first has shut, as it does for real.
    permit(two, 3, true)
    const taken = start(two)
    running.push(taken)
    // Its start ends only when it is in charge.
    await sleep(8_000)
    if (address() !== FIRST) throw new Error('the app left a hub that takes what he sends')
    permit(one, 3, true)
    await send('refused at the first')
    await sleep(10_000)
    if (address() !== FIRST) throw new Error('the app went to a hub that is not in charge')
    permit(two, 4)
    await send('refused as well')
    const over = await wait('the app at the second hub after a refusal', 40, async () => address() === SECOND)
    await taken.ready
    await wait('what was refused', 40, async () => (await taken.ask<number>('count', 'refused at the first')) === 1)
    if ((await again.ask<number>('count', 'refused at the first')) !== 0) throw new Error('the hub without charge wrote it')
    return `over after a refused message in ${over.toFixed(1)} s; at the second ${there.toFixed(1)} s after it started, back ${back.toFixed(1)} s after the first did; number ${known().epoch}`
  } finally {
    await run?.stop()
    for (const hub of running) await hub.gone()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv[2] === '--hub') await serve(process.argv[3]!)
else if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(await twoHubs(process.argv[2]!))
  process.exit(0)
}
