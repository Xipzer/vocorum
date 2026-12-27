// Projects from #general ("rails", onboarding-plan.md): the owner's app lists a machine's projects
// and the folders it could add, makes a new project in the machine's projects folder, or connects a
// folder that is there already. The hub asks the machine's Kimaki and passes its answer on:
//
//   app ─▶ GET  /client/machines/:machine/projects          ─▶ PROJECTS {request, op: 'list'}
//       ─▶ POST /client/machines/:machine/projects {name}   ─▶ PROJECTS {request, op: 'create', name, slug}
//       ─▶ POST /client/machines/:machine/projects/connect {path, move} ─▶ PROJECTS {request, op: 'connect', path, move}
//   Kimaki ─▶ PUT /hub/projects/answers/:request {status: 200 | 400 | 409, body}
//
// A machine whose Kimaki is away or does not do projects is 503; one that does not answer in time 504.
//
// A Kimaki that does not know PROJECTS (npm Kimaki, as friends run) on the computer the hub runs on
// (vocorum kimaki setup wrote its <machine>.env here): the hub does it itself. It makes the folder,
// runs that Kimaki's own `kimaki project add`, and reads the channel back from Kimaki's database.

import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import type http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { HttpError } from './auth.ts'
import { initHub, loadConfig } from './config.ts'
import { match, readJson } from './http.ts'
import { kimakiDbMade } from './kimaki-db.ts'
import { keptCommand } from './kimaki-setup.ts'
import { ADMIN_MACHINE } from './machine-names.ts'
import { botTokenKey, sha256 } from './store.ts'
import type { Hub } from './hub.ts'
import type { Viewer } from './client-api.ts'

export const PROJECTS_FEATURE = 'projects'
// Its Kimaki opens a folder for a channel the hub makes (channel-agent.ts).
export const BIND_FEATURE = 'projects-bind'
export const PROJECT_REGISTRATION_FEATURE = 'project-registration'
// Stable across restarts, independent of the bot secret and the machine's
// display name. A fresh registration gets a new random client id.
export const projectRegistrationId = (clientId: string) => sha256(`project-registration\0${clientId}`)
type Registration = { name: string; id: string; key: string; retired?: boolean }
class RegistrationChanged extends HttpError {
  readonly reason = 'registration-changed'
  constructor() { super(409, 'This machine changed. Check its projects again.') }
}

function expectedRegistration(value: unknown) {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) throw new HttpError(400, 'Invalid project registration')
  return value
}
const ASK_MS = 20_000
const run = promisify(execFile)
const SCAN_DEPTH = 3
const SCAN_MS = 3_000
const MAX_CANDIDATES = 200
const SKIP = new Set(['node_modules', 'Library', 'Applications', 'snap', 'go', 'vendor', 'target', 'dist', 'build'])

export type ProjectsList = {
  root: { path: string; how: string } | null
  projects: Array<{ channel_id: string; name: string; directory: string }>
  candidates: Array<{ path: string; name: string; kind: string; under_root: boolean }> | null
}

// The folder of a new project from the name he typed: one rule, which the app's preview reads too.
import { otherLetters, projectFolder, projectSlug } from './project-slug.ts'
import { channelName } from './settings.ts'
import { projectsRootFor } from './projects-root.ts'
export { projectSlug }

type Answer = { status: number; body: unknown }
const refuse = (status: 400 | 409, error: string): Answer => ({ status, body: { error } })
const isRepo = (dir: string) => fs.existsSync(path.join(dir, '.git'))

// A folder's own place, whichever link or letter case names it.
const real = (dir: string) => { try { return fs.realpathSync.native(dir) } catch { return path.resolve(dir) } }
// The home folder, what holds it, and the hub's own data with all in it are no project.
const within = (dir: string, outer: string) => (real(dir) + path.sep).startsWith(real(outer).replace(/[\\/]+$/, '') + path.sep)
const noProject = (dir: string, hub: string) => within(os.homedir(), dir) || within(hub, dir) || within(dir, hub)

function enclosingRepo(dir: string) {
  for (let up = path.dirname(dir); up !== path.dirname(up); up = path.dirname(up)) if (isRepo(up)) return up
  return null
}

// Git repositories a few levels under each start, not looking inside one.
async function findRepos(starts: string[]) {
  const found: string[] = []
  const until = Date.now() + SCAN_MS
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (found.length >= MAX_CANDIDATES || Date.now() > until) return
    if (isRepo(dir)) return void found.push(dir)
    if (depth === 0) return
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP.has(entry.name)) continue
      await walk(path.join(dir, entry.name), depth - 1)
    }
  }
  for (const start of starts) if (fs.existsSync(start)) await walk(start, SCAN_DEPTH)
  return [...new Set(found)]
}

export class MachineProjects {
  waitMs = ASK_MS
  // Where the hub looks for folders to add for a Kimaki here (default: the projects folder and home).
  scan: string[] | null = null
  // Where this Vocorum lies.
  program = path.resolve(import.meta.dirname, '..')
  private waiting = new Map<string, { registration: Registration; done: (answer: Answer) => void; cancel: () => void }>()
  private pending = new Set<Registration>()

  constructor(private readonly hub: Hub) {}

  // A name can be reused while a list is being read or a create is in
  // flight. Bind the stored row, the loaded gateway and the actual answer.
  private async registration(name: string) {
    const rows = (await this.hub.store.listBots()).filter(b => !b.revokedAt && b.machine.toLowerCase() === name)
    const row = rows.length === 1 && rows[0]
    if (!row) return null
    const key = `${row.clientId}:${row.secretHash}`
    if (this.hub.botTokens.get(key)?.toLowerCase() !== name) return null
    return { name, key, id: projectRegistrationId(row.clientId) }
  }

  private async stillCurrent(registration: Registration) {
    const current = await this.registration(registration.name)
    if (registration.retired || current?.key !== registration.key) throw new RegistrationChanged()
  }

  registrationsChanged() {
    for (const r of this.pending) if (this.hub.botTokens.get(r.key)?.toLowerCase() !== r.name) r.retired = true
    for (const request of this.waiting.values()) if (request.registration.retired) request.cancel()
  }

  private ask(registration: Registration, d: Record<string, unknown>): Promise<Answer> {
    const { name: machine, key } = registration
    if (!this.hub.queues.hasFeature(machine, PROJECTS_FEATURE, key)) {
      throw new HttpError(503, this.hub.queues.connected(machine) ? `The Kimaki on ${machine} cannot add projects yet: update it` : `${machine} is not connected`)
    }
    const request = crypto.randomBytes(9).toString('base64url')
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => (this.waiting.delete(request), reject(new HttpError(504, `${machine} did not answer in time`))), this.waitMs)
      this.waiting.set(request, {
        registration,
        done: (answer) => { clearTimeout(timer); this.waiting.delete(request); resolve(answer) },
        cancel: () => { clearTimeout(timer); this.waiting.delete(request); reject(new RegistrationChanged()) },
      })
      if (this.hub.queues.dispatch(machine, 'PROJECTS', { request, ...d }, PROJECTS_FEATURE, key) === 0) {
        clearTimeout(timer)
        this.waiting.delete(request)
        reject(new HttpError(503, `${machine} is not connected`))
      }
    })
  }

  // The Kimaki of this machine runs on the hub's computer and was set up by the hub.
  private local(machine: string) {
    if (!/^[a-z0-9_-]{1,64}$/i.test(machine) || machine.toLowerCase() === ADMIN_MACHINE) return null
    const envFile = path.join(this.hub.options.paths.root, `${machine.toLowerCase()}.env`)
    const text = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : ''
    const command = keptCommand(text)
    // Windows starts a program without a shell only when it is an .exe: node, which runs the hub's own Kimaki.
    if (!command || (process.platform === 'win32' && !/\.exe$/i.test(command[0]!))) return null
    const env = Object.fromEntries([...text.matchAll(/^([A-Z_][A-Z0-9_]*)=(.*)$/gm)].map((m) => [m[1]!, m[2]!]))
    return { command, env, dataDir: path.join(this.hub.options.paths.root, 'kimaki-data'), machine: machine.toLowerCase() }
  }

  // Whether the app may offer projects on this machine.
  available(machine: string, key = [...this.hub.botTokens].find(([, name]) => name.toLowerCase() === machine.toLowerCase())?.[0]) {
    // Nor on the admin agent, whose limits stand in its one folder, though its Kimaki could.
    if (machine.toLowerCase() === ADMIN_MACHINE || !key || this.hub.botTokens.get(key)?.toLowerCase() !== machine.toLowerCase()) return false
    if (this.hub.queues.hasFeature(machine, PROJECTS_FEATURE, key)) return true
    const here = this.local(machine)
    return !!here && botTokenKey(here.env['KIMAKI_BOT_TOKEN'] ?? '') === key
  }

  /** Its Kimaki opens a folder for a channel the hub makes. */
  binds(machine: string) {
    const key = [...this.hub.botTokens].find(([, name]) => name.toLowerCase() === machine.toLowerCase())?.[0]
    return key !== undefined && machine.toLowerCase() !== ADMIN_MACHINE && this.hub.queues.hasFeature(machine, PROJECTS_FEATURE, key) && this.hub.queues.hasFeature(machine, BIND_FEATURE, key)
  }

  /** Its projects folder can be changed: by a Kimaki that takes `root`, or here by the hub. */
  movesRoot(machine: string) {
    return this.binds(machine) || (!this.hub.queues.hasFeature(machine, PROJECTS_FEATURE) && this.available(machine))
  }

  private root() {
    // Read each time: vocorum setup may set it while the hub runs.
    const chosen = loadConfig(this.hub.options.paths)?.projectsRoot
    return chosen ? { path: path.resolve(chosen), how: 'chosen' } : { path: projectsRootFor(), how: 'default' }
  }

  private async localProjects(dataDir: string) {
    const file = path.join(dataDir, 'kimaki.db')
    if (!kimakiDbMade(file)) return []
    const db = new DatabaseSync(file, { readOnly: true })
    let rows: Array<{ channel_id: string; directory: string }> = []
    try {
      db.exec('PRAGMA busy_timeout = 5000')
      rows = db.prepare("SELECT channel_id, directory FROM channel_directories WHERE channel_type = 'text'").all() as typeof rows
    } catch {
      // Not read this time.
    } finally {
      db.close()
    }
    const channels = await this.hub.twin.prisma.channel.findMany({ where: { id: { in: rows.map((r) => r.channel_id) } }, select: { id: true, name: true } })
    const names = new Map(channels.map((c) => [c.id, c.name]))
    return rows.map((r) => ({ channel_id: r.channel_id, name: names.get(r.channel_id) ?? path.basename(r.directory), directory: r.directory }))
  }

  private async localAnswer(kimaki: NonNullable<ReturnType<MachineProjects['local']>>, d: Record<string, unknown>, registration: Registration): Promise<Answer> {
    const root = this.root()
    const projects = await this.localProjects(kimaki.dataDir)
    await this.stillCurrent(registration)
    const connected = new Set(projects.map((p) => real(p.directory)))
    const add = async (directory: string): Promise<Answer> => {
      await this.stillCurrent(registration)
      const [bin, ...pre] = kimaki.command
      const done = await run(bin!, [...pre, 'project', 'add', directory, '--data-dir', kimaki.dataDir, '--guild', this.hub.options.config.guildId, '--machine-name', kimaki.machine], { windowsHide: true, env: { ...process.env, ...kimaki.env }, timeout: 60_000 }).catch((error: Error & { stderr?: string }) => error)
      if (done instanceof Error) return refuse(409, `Kimaki could not add it: ${(done.stderr || done.message).trim().split('\n').at(-1)!.slice(0, 200)}`)
      const channel = /<#(\d{1,20})>/.exec(done.stdout)?.[1] ?? (await this.localProjects(kimaki.dataDir)).find((p) => path.resolve(p.directory) === directory)?.channel_id
      return channel ? { status: 200, body: { channel_id: channel, directory } } : refuse(409, 'Kimaki made no channel for it')
    }
    if (d['op'] === 'list') {
      const repos = await findRepos(this.scan ?? [root.path, os.homedir()])
      const candidates = repos.filter((dir) => !connected.has(real(dir))).map((dir) => ({ path: dir, name: path.basename(dir), kind: 'git', under_root: dir.startsWith(root.path + path.sep) }))
      return { status: 200, body: { root, projects, candidates } }
    }
    if (d['op'] === 'create') {
      const slug = String(d['slug'])
      const directory = path.join(root.path, slug)
      if (fs.existsSync(directory) || connected.has(directory)) return refuse(409, `A folder named ${slug} is in ${root.path} already`)
      fs.mkdirSync(directory, { recursive: true })
      await run('git', ['init', '-q'], { cwd: directory, timeout: 10_000 }).catch(() => null)
      return add(directory)
    }
    if (d['op'] !== 'connect' && d['op'] !== 'root') return refuse(400, 'This Kimaki cannot do that')
    const from = path.resolve(String(d['path']))
    if (d['op'] === 'root') {
      // C:\Code on a Mac would be made as a folder of that name wherever the hub runs.
      if (!path.isAbsolute(String(d['path']))) return refuse(400, `${String(d['path'])} is not a full folder path on this computer`)
      if (fs.statSync(from, { throwIfNoEntry: false })?.isDirectory() === false) return refuse(409, `${from} is not a folder`)
      if (isRepo(from) || enclosingRepo(from)) return refuse(409, `${from} is inside a git repository`)
      try {
        fs.mkdirSync(from, { recursive: true })
      } catch (error) {
        return refuse(409, `${from} could not be made: ${(error as Error).message}`)
      }
      initHub(this.hub.options.paths, { projectsRoot: from })
      return { status: 200, body: { root: { path: from, how: 'chosen' } } }
    }
    if (!fs.statSync(from, { throwIfNoEntry: false })?.isDirectory()) return refuse(400, `${from} is not a folder on this computer`)
    if (noProject(from, this.hub.options.paths.root)) return refuse(409, `${from} cannot be a project`)
    if (connected.has(real(from))) return refuse(409, `${from} has a channel already`)
    let directory = from
    if (d['move'] === true) {
      const outer = isRepo(from) ? null : enclosingRepo(from)
      if (outer) return refuse(409, `${from} is inside another git repository (${outer}); move that one instead`)
      directory = path.join(root.path, path.basename(from))
      if (directory !== from) {
        if (fs.existsSync(directory)) return refuse(409, `A folder named ${path.basename(from)} is in ${root.path} already`)
        fs.mkdirSync(root.path, { recursive: true })
        try {
          fs.renameSync(from, directory)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
          fs.cpSync(from, directory, { recursive: true })
          fs.rmSync(from, { recursive: true, force: true })
        }
      }
    }
    return add(directory)
  }

  async passOn(machine: string, d: Record<string, unknown>, expected?: string) {
    if (machine.toLowerCase() === ADMIN_MACHINE && d['op'] !== 'coordinator') throw new HttpError(409, 'The admin agent works in its own folder alone')
    const registration = await this.registration(machine.toLowerCase())
    if (expected !== undefined && registration?.id !== expected) throw new RegistrationChanged()
    if (!registration) throw new HttpError(503, `${machine} is not connected`)
    this.pending.add(registration)
    let answer: Answer
    try {
      const here = this.hub.queues.hasFeature(machine, PROJECTS_FEATURE, registration.key) ? null : this.local(machine)
      if (here && botTokenKey(here.env['KIMAKI_BOT_TOKEN'] ?? '') !== registration.key) throw new RegistrationChanged()
      answer = here ? await this.localAnswer(here, d, registration) : await this.ask(registration, d)
      await this.stillCurrent(registration)
    } finally {
      this.pending.delete(registration)
    }
    if (answer.status === 200) {
      // The legacy bot contract stays unchanged. Only the hub supplies the
      // identity, and only a client that requested a bound answer receives it.
      if (!answer.body || typeof answer.body !== 'object' || Array.isArray(answer.body)) {
        if (expected !== undefined) throw new HttpError(502, 'The machine returned an invalid project response')
        return answer.body
      }
      const { registration_id, ...said } = answer.body as Record<string, unknown>, body = d['op'] === 'list' ? this.offered(machine, said) : said
      return expected === undefined ? body : { ...body, registration_id: registration.id }
    }
    const error = (answer.body as { error?: unknown } | null)?.error
    throw new HttpError(answer.status === 400 || answer.status === 409 ? answer.status : 502, typeof error === 'string' && error ? error.slice(0, 300) : `${machine} refused it`)
  }

  // Vocorum's own folder on this computer lies among his, and is no project he forgot. He can still add it by its path.
  private offered(machine: string, body: Record<string, unknown>) {
    return this.local(machine) && Array.isArray(body['candidates']) ? { ...body, candidates: body['candidates'].filter((c) => !c || typeof c.path !== 'string' || real(c.path) !== real(this.program)) } : body
  }

  // The machine's projects, for the app and the Setup and health rows; null when it cannot say.
  async list(machine: string, expected?: string): Promise<ProjectsList | null> {
    return ((await this.passOn(machine, { op: 'list' }, expected).catch(() => null)) as ProjectsList | null) ?? null
  }

  async handleClient(req: http.IncomingMessage, pathname: string, v: Viewer): Promise<unknown | undefined> {
    const list = match('/client/machines/:machine/projects', pathname)
    const connect = match('/client/machines/:machine/projects/connect', pathname)
    if (!list && !connect) return undefined
    if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner adds projects')
    const machine = decodeURIComponent((list ?? connect)!['machine']!)
    const query = new URL(req.url ?? '/', 'http://x').searchParams.getAll('expected_registration')
    if (query.length > 1 || (query.length && req.method !== 'GET')) throw new HttpError(400, 'Invalid project registration')
    if (list && req.method === 'GET') return this.passOn(machine, { op: 'list' }, expectedRegistration(query[0]))
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed')
    const body = await readJson(req)
    const expected = expectedRegistration(body['expected_registration'])
    if (list) {
      const name = typeof body['name'] === 'string' ? body['name'].trim() : ''
      const slug = projectFolder(name)
      if (!slug) throw new HttpError(400, 'Give the project a name with a letter or number in it')
      const made = await this.passOn(machine, { op: 'create', name, slug }, expected)
      if (otherLetters(name)) await this.calledAsTyped(made, slug, name)
      return made
    }
    const path = body['path']
    if (typeof path !== 'string' || !(path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path)) || path.length > 4096) throw new HttpError(400, 'path must be a full folder path')
    if (body['move'] !== undefined && typeof body['move'] !== 'boolean') throw new HttpError(400, 'move must be true or false')
    return this.passOn(machine, { op: 'connect', path, move: body['move'] === true }, expected)
  }

  // The machine calls the channel by its folder, which cannot have an Arabic or a Chinese letter: the channel can.
  private async calledAsTyped(made: unknown, slug: string, name: string) {
    const id = (made as { channel_id?: unknown } | null)?.channel_id
    const channel = typeof id === 'string' ? await this.hub.twin.prisma.channel.findUnique({ where: { id }, select: { id: true, type: true, name: true } }) : null
    if (channel?.type === 0 && channel.name === slug) await this.hub.twin.simulateChannelUpdate({ channelId: channel.id, name: channelName(name, 0) })
  }

  // PUT /hub/projects/answers/:request {status, body}: the machine's answer.
  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    const params = match('/hub/projects/answers/:request', pathname)
    if (!params || req.method !== 'PUT') throw new HttpError(404, 'Not found')
    const waiting = this.waiting.get(params['request']!)
    const key = botTokenKey((req.headers.authorization ?? '').replace(/^Bot\s+/i, ''))
    if (!waiting || waiting.registration.name !== machine.toLowerCase() || waiting.registration.key !== key) throw new HttpError(404, 'Nothing was asked under that id')
    const body = await readJson(req)
    if (this.waiting.get(params['request']!) !== waiting) throw new HttpError(404, 'Nothing was asked under that id')
    const status = body['status']
    if (status !== 200 && status !== 400 && status !== 409) throw new HttpError(400, 'status must be 200, 400 or 409')
    waiting.done({ status, body: body['body'] ?? null })
    return {}
  }
}
