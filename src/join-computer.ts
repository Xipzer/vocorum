// The other half of "Add a computer" (add-computer.ts): `vocorum join <address>:<port>/<fingerprint>`, which the install
// script runs with --join. This computer gets an agent that answers on that hub, and no hub of its own.
//
// It and everything it imports run on Node alone (tests/join-computer.test.ts): the packages, 290 MB, are the hub's.
//
//   the hub's certificate authority, compared with the fingerprint in the line ─▶ from then on only what it signed
//   ─▶ the code, typed here and looked at ─▶ Kimaki and OpenCode ─▶ the code again, for this computer's key ─▶ the agent
//
// The key comes last, so a slow download costs nothing but another code. joined.json, 0600, says where the hub is. Before
// the key is asked for, a number only this computer has is in it: an answer that got lost is asked for again with that.

import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import { typed } from './ask.ts'
import { botEnv, notCounted, trusting, websiteLine, type HubPaths } from './config.ts'
import { firstStart } from './first-start.ts'
import { agentEnv, findKimaki, hasPrograms, installPrograms, kimakiArgs, kimakiCommand, kimakiService, ownPrograms, PROGRAMS, PROGRAMS_SIZE, runBy, startKimaki, tooLittleRoom } from './kimaki-setup.ts'
import { discordPeer } from './discord/side.ts'
import { NAME } from './machine-names.ts'
import { mendNative } from './native-parts.ts'
import { logSize, oldOpencode, portTaken, takeOtherPort } from './opencode-free-port.ts'
import { oldOpencodeWords } from './opencode-old.ts'
import { ownCommand } from './own-command.ts'
import { runningPid } from './folder-owner.ts'
import { definedFor, dropScripts, agentAfter, readEnv, serviceManager, stopAgent } from './platform.ts'
import { writeWhole } from './whole-file.ts'

export type Where = { address: string; httpPort: number; fingerprint: string }
type Joined = Where & { port: number; hub: string; claim: string; machine: string | null }
type Answer = { status: number; body: Record<string, unknown> }

const file = (paths: HubPaths) => path.join(paths.root, 'joined.json')
export const caFile = (paths: HubPaths) => path.join(paths.ca, 'ca.crt')
const SYSTEMS: Partial<Record<NodeJS.Platform, string>> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }
const ANSWER_MS = 20_000
const ONLINE_MS = 5 * 60_000
export const AGAIN = 'On the hub open Machines, Add a computer'

export function joined(paths: HubPaths): Joined | null {
  try { return JSON.parse(fs.readFileSync(file(paths), 'utf8')) as Joined } catch { return null }
}

export function whereOf(text: string): Where {
  const at = /^(?:\[([0-9a-f:]+)\]|([a-z0-9.-]+)):(\d{1,5})\/([0-9a-f]{64})$/i.exec(text.trim())
  if (!at) throw new Error(`This line is not whole. ${AGAIN} and copy it again.`)
  return { address: (at[1] ?? at[2])!, httpPort: Number(at[3]), fingerprint: at[4]!.toLowerCase() }
}

function ask(way: typeof http | typeof https, options: https.RequestOptions, body?: object): Promise<{ status: number; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const text = body && JSON.stringify(body)
    const req = way.request({ ...options, agent: false, timeout: ANSWER_MS, headers: { ...options.headers, ...(text && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) }) } }, (res) => {
      const parts: Buffer[] = []
      let size = 0
      res.on('data', (part: Buffer) => {
        size += part.length
        if (size > 1_000_000) req.destroy(new Error('the answer is too long'))
        else parts.push(part)
      })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts) }))
      res.on('error', reject)
    })
    req.on('timeout', () => req.destroy(new Error('no answer')))
    req.on('error', reject)
    req.end(text)
  })
}

const json = ({ status, body }: { status: number; body: Buffer }): Answer => {
  try { return { status, body: JSON.parse(body.toString('utf8')) as Record<string, unknown> } } catch { return { status, body: {} } }
}

/** The hub's certificate authority, only when it is the one the line names. Nothing was sent to anybody before that. */
async function authority(where: Where): Promise<{ pem: string; port: number }> {
  const get = async (name: string) => {
    const answer = await ask(http, { host: where.address, port: where.httpPort, path: name }).catch((error: Error) => {
      const tailscale = /^(100\.|fd7a:115c:a1e0:)/i.test(where.address)
      throw new Error(`This computer does not reach the hub at ${where.address} (${error.message}). ${tailscale ? 'Install Tailscale here, sign in with the same account as on the hub, then run the line again.' : 'Is it on, and is this computer in the same network?'}`)
    })
    if (answer.status !== 200) throw new Error(`What answers at ${where.address}:${where.httpPort} is not this hub. ${AGAIN} and copy the new line.`)
    return answer.body
  }
  const der = await get('/vocorum-ca.crt')
  if (crypto.createHash('sha256').update(der).digest('hex') !== where.fingerprint) throw new Error(`What answers at ${where.address} is not the hub of this line, so nothing was sent to it. ${AGAIN} and copy the line again.`)
  const port = Number(json({ status: 200, body: await get('/vocorum-hub.json') }).body['port'])
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('The hub did not say where it listens.')
  return { pem: `-----BEGIN CERTIFICATE-----\n${der.toString('base64').replace(/(.{64})/g, '$1\n').trimEnd()}\n-----END CERTIFICATE-----\n`, port }
}

/** A call to the hub, which only what that authority signed can answer. */
const calls = (address: string, port: number, ca: string) => async (method: string, pathname: string, body?: object, key?: string) => json(await ask(https, { host: address, port, ca, method, path: pathname, headers: key ? { authorization: `Bot ${key}` } : {} }, body))
type Call = ReturnType<typeof calls>

const refused = ({ status, body }: Answer): string => {
  switch (body['why']) {
    case 'tagged': return 'This computer is in Tailscale under a tag, so it belongs to no account, and the hub lets in only yours. Sign in to Tailscale here with your own account, then run the line again.'
    case 'account': return 'This computer is in Tailscale under another account than yours, so the hub does not let it in. Sign in there with your own, then run the line again.'
    case 'wrong': return 'That is not the code.'
    case 'expired': return `The code has expired. ${AGAIN} and type the new one.`
    case 'used': return `The code was used already. ${AGAIN} and type the new one.`
    case 'tries': return `There were five wrong codes, so this one does not work any more. ${AGAIN} and type the new one.`
    case 'none': return `No code works now. ${AGAIN} and type the new one.`
    default: return status === 404 ? 'This hub cannot add a computer yet. Update it first: Settings, Updates.' : `The hub answered ${status}${typeof body['error'] === 'string' ? `: ${body['error']}` : ''}.`
  }
}
const askedAgain = (answer: Answer) => ['code', 'wrong', 'expired', 'used', 'tries', 'none'].includes(String(answer.body['why']))

export type Options = { log?: (line: string) => void; code?: () => Promise<string>; name: string; platform?: NodeJS.Platform }

export async function join(paths: HubPaths, line: string | null, repo: string, { log = console.log, code: read = () => typed('Code: '), name, platform = process.platform }: Options): Promise<{ machine: string; online: boolean }> {
  if (fs.existsSync(paths.config)) throw new Error('This computer has a Vocorum of its own. It can be a hub or an added computer, not both. To add it, first take its own away: vocorum uninstall')
  const before = joined(paths)
  const where = line === null ? before : whereOf(line)
  if (!where) throw new Error(`Which hub? ${AGAIN}, and paste the line from there.`)
  if (before && before.fingerprint !== where.fingerprint) throw new Error(`This computer was added to another hub (${before.hub}). Take it away there first: vocorum uninstall --yes`)
  const { pem, port } = await authority(where)
  const call = calls(where.address, port, pem)
  const seen = await call('GET', '/hub/join').catch((error: NodeJS.ErrnoException) => {
    throw new Error(error.code === 'ERR_TLS_CERT_ALTNAME_INVALID' ? `The hub's certificate does not name ${where.address}. On the hub run: vocorum setup` : `The hub does not answer at ${where.address}:${port} (${error.message}).`)
  })
  if (seen.status !== 200) throw new Error(refused(seen))
  fs.mkdirSync(paths.root, { recursive: true, mode: 0o700 })
  const state: Joined = { address: where.address, httpPort: where.httpPort, fingerprint: where.fingerprint, port, hub: String(seen.body['hub'] ?? where.address), claim: before?.claim ?? crypto.randomBytes(32).toString('hex'), machine: before?.machine ?? null }
  const envFile = () => path.join(paths.root, `${state.machine}.env`)
  const keep = () => writeWhole(file(paths), `${JSON.stringify(state, null, 1)}\n`)
  // Its own key still opens the hub: only the programs and the address may be new.
  let key = state.machine ? (readEnv(envFile())['KIMAKI_BOT_TOKEN'] ?? null) : null
  const known = key ? await call('GET', '/hub/computer', undefined, key) : null
  // A hub that starts just now, or fails, has not said that this computer was removed.
  if (known && ![200, 401, 404].includes(known.status)) throw new Error(`${refused(known)} Run the line again in a moment.`)
  if (known && known.status !== 200) {
    log('This computer was removed on the hub, so it needs a new code.')
    await stopHere(paths, state.machine!)
    fs.rmSync(envFile(), { force: true })
    Object.assign(state, { machine: null, claim: crypto.randomBytes(32).toString('hex') })
    key = null
  }
  keep()
  const checked = async () => {
    for (;;) {
      const typedIn = await read()
      if (!typedIn) continue
      const answer = await call('POST', '/hub/join', { code: typedIn, check: true, name, system: SYSTEMS[platform] ?? platform })
      if (answer.status === 200) return typedIn
      if (!askedAgain(answer)) throw new Error(refused(answer))
      log(refused(answer))
    }
  }
  let code = ''
  if (!key) {
    log(`Type the code that ${state.hub} shows under Machines, Add a computer.`)
    code = await checked()
  }
  await programs(paths, state.machine, log)
  if (!key) {
    for (;;) {
      const answer = await patient(() => call('POST', '/hub/join', { code, claim: state.claim, name, system: SYSTEMS[platform] ?? platform }), log)
      const { machine, client_id: clientId, secret, bot_user_id: botUserId } = answer.body as Record<string, string>
      if (answer.status === 200 && NAME.test(machine ?? '') && /^[\w-]{1,64}$/.test(clientId ?? '') && /^[0-9a-f]{64}$/.test(secret ?? '') && /^\d{1,20}$/.test(botUserId ?? '')) {
        state.machine = machine!
        const { text } = await agentEnv(paths, { command: await kimaki(paths) })
        writeWhole(envFile(), trusting(`${botEnv({ publicUrl: at(state), botUserId: botUserId! }, { clientId: clientId!, secret: secret! }, { local: false })}${text}`, caFile(paths)))
        keep()
        break
      }
      if (!askedAgain(answer)) throw new Error(refused(answer))
      log(refused(answer))
      code = await checked()
    }
  } else {
    const text = await runBy(paths, fs.readFileSync(envFile(), 'utf8'), await kimaki(paths))
    writeWhole(envFile(), trusting(notCounted(text.replace(/^KIMAKI_GATEWAY_PROXY_URL=.*$/m, () => `KIMAKI_GATEWAY_PROXY_URL=${at(state).replace(/^http/, 'ws')}`).replace(/^KIMAKI_WEBSITE_URL=.*$/m, () => websiteLine(at(state)))), caFile(paths)))
  }
  fs.mkdirSync(paths.ca, { recursive: true, mode: 0o700 })
  writeWhole(caFile(paths), pem)
  const machine = state.machine!
  await ownCommand(paths, repo)
  dropScripts()
  // An agent from before, on a computer that has no Node.js, is given the one that runs this.
  const has = definedFor({ name: await kimakiService(paths), pid: path.join(paths.root, 'kimaki.pid'), envFile: envFile() }, 'PATH')?.value
  const lacks = typeof has === 'string' && agentAfter(has) !== ''
  if (!lacks && await call('GET', '/hub/computer', undefined, readEnv(envFile())['KIMAKI_BOT_TOKEN']).then(({ body }) => body['online'] === true, () => false) && before?.address === state.address && before.port === state.port) return { machine, online: true }
  if (key) await stopHere(paths, machine)
  // A hub from before this does not name its server: the agent then greets as it always did.
  const { guild } = (await call('GET', '/hub/computer', undefined, readEnv(envFile())['KIMAKI_BOT_TOKEN']).catch(() => ({ body: {} as Record<string, unknown> }))).body
  if (typeof guild === 'string') await firstStart(paths, { machine, command: await kimaki(paths), guild })
  const logged = logSize(paths)
  await startKimaki(paths, { machine, command: await kimaki(paths), args: kimakiArgs(paths, machine, [], discordPeer(paths) ?? undefined), keep: false })
  if (discordPeer(paths)) await (await import('./discord/theirs.ts')).startDiscordSide(paths)
  log('Waiting for its first start (this can take a few minutes)...')
  return { machine, online: await comesOnline(paths, () => call('GET', '/hub/computer', undefined, readEnv(envFile())['KIMAKI_BOT_TOKEN']), log, logged) }
}

export const at = ({ address, port }: { address: string; port: number }) => `https://${address.includes(':') ? `[${address}]` : address}:${port}`
const kimaki = async (paths: HubPaths) => kimakiCommand((await findKimaki(paths)) ?? '')

/** Kimaki and OpenCode as this Vocorum names them. The ones that run are stopped only when the new ones are there. */
async function programs(paths: HubPaths, machine: string | null, log: (line: string) => void) {
  const lock = (dir: string) => { try { return fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8') } catch { return null } }
  const own = lock(ownPrograms(paths))
  // Those that came before they had all they need in Windows.
  if (own === null ? await hasPrograms(paths) : own === lock(PROGRAMS)) return mendNative(ownPrograms(paths))
  const short = tooLittleRoom(paths)
  if (short) throw new Error(`There is not enough space here: the agent needs ${short.needMb} MB, and ${short.freeMb} MB are free.`)
  log(`Getting the agent (Kimaki and OpenCode, ${PROGRAMS_SIZE.downloadMb} MB).`)
  let said = 0
  await installPrograms(paths, (mb) => {
    if (mb < said + 50) return
    said = mb
    log(`  ${Math.min(mb, PROGRAMS_SIZE.downloadMb)} of ${PROGRAMS_SIZE.downloadMb} MB`)
  }, () => false, async () => { if (machine) await stopHere(paths, machine) })
}

async function stopHere(paths: HubPaths, machine: string) {
  const port = Number(readEnv(path.join(paths.root, `${machine}.env`))['KIMAKI_LOCK_PORT']) || 0
  // Both run on the programs that may be new now.
  if (discordPeer(paths)) await (await import('./discord/theirs.ts')).stopDiscordSide(paths)
  await stopAgent({ name: await kimakiService(paths), pid: path.join(paths.root, 'kimaki.pid'), port })
}

/** The line may break just when the answer is on its way: asked again, with the same number. */
async function patient(work: () => Promise<Answer>, log: (line: string) => void): Promise<Answer> {
  for (let n = 1; ; n++) {
    try {
      return await work()
    } catch (error) {
      if (n === 10) throw new Error(`The hub does not answer any more (${(error as Error).message}). Run the line again; the same code still works for this computer.`)
      if (n === 1) log('The hub does not answer. Trying again...')
      await new Promise((resolve) => setTimeout(resolve, 3_000))
    }
  }
}

async function comesOnline(paths: HubPaths, look: () => Promise<Answer>, log: (line: string) => void, logged: number) {
  const until = Date.now() + ONLINE_MS, pid = path.join(paths.root, 'kimaki.pid')
  const managed = (await serviceManager()) !== null
  while (Date.now() < until) {
    if (await look().then(({ body }) => body['online'] === true, () => false)) return true
    const old = oldOpencode(paths, logged)
    if (old) throw new Error(oldOpencodeWords(old, undefined, 'run the line again; it needs no code'))
    const taken = await portTaken(paths)
    const moved = taken && await takeOtherPort(paths, taken)
    if (moved) log(`Port ${moved.from} is held by another program, so OpenCode uses ${moved.to}.`)
    else if (!managed && runningPid(pid) === null) return false
    await new Promise((resolve) => setTimeout(resolve, 1_500))
  }
  return false
}

type Together = { servers: Array<{ id: string; name: string }>; copy: boolean }
/** What the hub says of this computer; with `body`, its Kimaki on Discord may answer there too. That may take a code. */
export async function askHub(paths: HubPaths): Promise<{ online?: unknown }>
export async function askHub(paths: HubPaths, body: object, read: () => Promise<string>, log: (line: string) => void): Promise<Together>
export async function askHub(paths: HubPaths, body?: object, read?: () => Promise<string>, log?: (line: string) => void): Promise<object> {
  const state = joined(paths)
  const key = state?.machine && readEnv(path.join(paths.root, `${state.machine}.env`))['KIMAKI_BOT_TOKEN']
  if (!key) throw new Error(`This computer was not added to its end. ${AGAIN}, and run the line from there.`)
  const call = calls(state.address, state.port, fs.readFileSync(caFile(paths), 'utf8'))
  if (!body) return (await call('GET', '/hub/computer', undefined, key)).body
  let answer = await call('POST', '/hub/computer', body, key)
  for (let first = true; askedAgain(answer); first = false) {
    log!(first ? `${AGAIN}, press Get a code, and type it here.` : refused(answer))
    answer = await call('POST', '/hub/computer', { ...body, code: await read!() }, key)
  }
  if (answer.status !== 200) throw new Error(answer.status === 405 ? 'This hub cannot do that yet. Update it first: Settings, Updates.' : refused(answer))
  return answer.body
}

/** Takes back this computer's key on the hub, before everything here goes. False: the hub did not hear it. */
export async function leave(paths: HubPaths): Promise<boolean> {
  const state = joined(paths)
  if (!state?.machine) return true
  const key = readEnv(path.join(paths.root, `${state.machine}.env`))['KIMAKI_BOT_TOKEN']
  if (!key || !fs.existsSync(caFile(paths))) return false
  return calls(state.address, state.port, fs.readFileSync(caFile(paths), 'utf8'))('DELETE', '/hub/computer', undefined, key).then(({ status }) => status === 200 || status === 401, () => false)
}
