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
import { loadConfig } from './config.ts'
import { match, readJson } from './http.ts'
import type { Hub } from './hub.ts'
import type { Viewer } from './client-api.ts'

export const PROJECTS_FEATURE = 'projects'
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

// The folder of a new project, from the name he typed (the app previews the same): lowercase, accents
// dropped, runs of anything but a-z 0-9 _ - one dash, no dash at either end, at most 64.
export function projectSlug(name: string) {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '')
}

// Where new projects go when nobody chose (the owner's rule, onboarding-plan.md): a folder the person
// keeps code in already, in this order: the projects folder of a JetBrains IDE (<Ide>Projects), then
// ~/Projects, then ~/Code; else ~/Projects (made with the first project). The fork's hub-projects.ts
// keeps the same order.
const IDE_FOLDER = /^[A-Z][a-z]+Projects$/
export function projectsRootFor(home = os.homedir()) {
  const isDir = (dir: string) => fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true
  const ide = (fs.existsSync(home) ? fs.readdirSync(home) : []).filter((name) => IDE_FOLDER.test(name)).sort()
  const found = [...ide, 'Projects', 'Code'].map((name) => path.join(home, name)).find(isDir)
  return found ?? path.join(home, 'Projects')
}

type Answer = { status: number; body: unknown }
const refuse = (status: 400 | 409, error: string): Answer => ({ status, body: { error } })
const isRepo = (dir: string) => fs.existsSync(path.join(dir, '.git'))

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
  private waiting = new Map<string, { machine: string; done: (answer: Answer) => void }>()

  constructor(private readonly hub: Hub) {}

  private ask(machine: string, d: Record<string, unknown>): Promise<Answer> {
    const name = machine.toLowerCase()
    if (!this.hub.queues.hasFeature(name, PROJECTS_FEATURE)) {
      throw new HttpError(503, this.hub.queues.connected(name) ? `The Kimaki on ${machine} cannot add projects yet: update it` : `${machine} is not connected`)
    }
    const request = crypto.randomBytes(9).toString('base64url')
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => (this.waiting.delete(request), reject(new HttpError(504, `${machine} did not answer in time`))), this.waitMs)
      this.waiting.set(request, { machine: name, done: (answer) => (clearTimeout(timer), this.waiting.delete(request), resolve(answer)) })
      if (this.hub.queues.dispatch(name, 'PROJECTS', { request, ...d }, PROJECTS_FEATURE) === 0) {
        clearTimeout(timer)
        this.waiting.delete(request)
        reject(new HttpError(503, `${machine} is not connected`))
      }
    })
  }

  // The Kimaki of this machine runs on the hub's computer and was set up by the hub.
  private local(machine: string) {
    if (process.platform === 'win32' || !/^[a-z0-9_-]{1,64}$/i.test(machine)) return null
    const envFile = path.join(this.hub.options.paths.root, `${machine.toLowerCase()}.env`)
    const text = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : ''
    const command = /^# kimaki: (.+)$/m.exec(text)?.[1]?.trim()
    if (!command) return null
    const env = Object.fromEntries([...text.matchAll(/^([A-Z_][A-Z0-9_]*)=(.*)$/gm)].map((m) => [m[1]!, m[2]!]))
    return { command, env, dataDir: path.join(this.hub.options.paths.root, 'kimaki-data'), machine: machine.toLowerCase() }
  }

  // Whether the app may offer projects on this machine.
  available(machine: string) {
    return this.hub.queues.hasFeature(machine.toLowerCase(), PROJECTS_FEATURE) || this.local(machine) !== null
  }

  private root() {
    // Read each time: vocorum setup may set it while the hub runs.
    const chosen = loadConfig(this.hub.options.paths)?.projectsRoot
    return chosen ? { path: path.resolve(chosen), how: 'chosen' } : { path: projectsRootFor(), how: 'default' }
  }

  private async localProjects(dataDir: string) {
    const file = path.join(dataDir, 'kimaki.db')
    if (!fs.existsSync(file)) return []
    const db = new DatabaseSync(file, { readOnly: true })
    let rows: Array<{ channel_id: string; directory: string }> = []
    try {
      db.exec('PRAGMA busy_timeout = 5000')
      rows = db.prepare("SELECT channel_id, directory FROM channel_directories WHERE channel_type = 'text'").all() as typeof rows
    } catch {
      // Its tables are made on its first start.
    } finally {
      db.close()
    }
    const channels = await this.hub.twin.prisma.channel.findMany({ where: { id: { in: rows.map((r) => r.channel_id) } }, select: { id: true, name: true } })
    const names = new Map(channels.map((c) => [c.id, c.name]))
    return rows.map((r) => ({ channel_id: r.channel_id, name: names.get(r.channel_id) ?? path.basename(r.directory), directory: r.directory }))
  }

  private async localAnswer(kimaki: NonNullable<ReturnType<MachineProjects['local']>>, d: Record<string, unknown>): Promise<Answer> {
    const root = this.root()
    const projects = await this.localProjects(kimaki.dataDir)
    const connected = new Set(projects.map((p) => path.resolve(p.directory)))
    const add = async (directory: string): Promise<Answer> => {
      const script = `${kimaki.command} project add "$1" --data-dir "$2" --guild "$3" --machine-name "$4"`
      const done = await run('/bin/sh', ['-c', script, 'sh', directory, kimaki.dataDir, this.hub.options.config.guildId, kimaki.machine], { env: { ...process.env, ...kimaki.env }, timeout: 60_000 }).catch((error: Error & { stderr?: string }) => error)
      if (done instanceof Error) return refuse(409, `Kimaki could not add it: ${(done.stderr || done.message).trim().split('\n').at(-1)!.slice(0, 200)}`)
      const channel = /<#(\d{1,20})>/.exec(done.stdout)?.[1] ?? (await this.localProjects(kimaki.dataDir)).find((p) => path.resolve(p.directory) === directory)?.channel_id
      return channel ? { status: 200, body: { channel_id: channel, directory } } : refuse(409, 'Kimaki made no channel for it')
    }
    if (d['op'] === 'list') {
      const repos = await findRepos(this.scan ?? [root.path, os.homedir()])
      const candidates = repos.filter((dir) => !connected.has(path.resolve(dir))).map((dir) => ({ path: dir, name: path.basename(dir), kind: 'git', under_root: dir.startsWith(root.path + path.sep) }))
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
    const from = path.resolve(String(d['path']))
    if (!fs.statSync(from, { throwIfNoEntry: false })?.isDirectory()) return refuse(400, `${from} is not a folder on this computer`)
    if (connected.has(from)) return refuse(409, `${from} has a channel already`)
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

  private async passOn(machine: string, d: Record<string, unknown>) {
    const here = this.hub.queues.hasFeature(machine.toLowerCase(), PROJECTS_FEATURE) ? null : this.local(machine)
    const answer = here ? await this.localAnswer(here, d) : await this.ask(machine, d)
    if (answer.status === 200) return answer.body
    const error = (answer.body as { error?: unknown } | null)?.error
    throw new HttpError(answer.status === 400 || answer.status === 409 ? answer.status : 502, typeof error === 'string' && error ? error.slice(0, 300) : `${machine} refused it`)
  }

  // The machine's projects, for the app and the Setup and health rows; null when it cannot say.
  async list(machine: string): Promise<ProjectsList | null> {
    return ((await this.passOn(machine, { op: 'list' }).catch(() => null)) as ProjectsList | null) ?? null
  }

  async handleClient(req: http.IncomingMessage, pathname: string, v: Viewer): Promise<unknown | undefined> {
    const list = match('/client/machines/:machine/projects', pathname)
    const connect = match('/client/machines/:machine/projects/connect', pathname)
    if (!list && !connect) return undefined
    if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner adds projects')
    const machine = decodeURIComponent((list ?? connect)!['machine']!)
    if (list && req.method === 'GET') return this.passOn(machine, { op: 'list' })
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed')
    const body = await readJson(req)
    if (list) {
      const name = typeof body['name'] === 'string' ? body['name'].trim() : ''
      const slug = projectSlug(name)
      if (!slug) throw new HttpError(400, 'Give the project a name with a letter or number in it')
      return this.passOn(machine, { op: 'create', name, slug })
    }
    const path = body['path']
    if (typeof path !== 'string' || !(path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path)) || path.length > 4096) throw new HttpError(400, 'path must be a full folder path')
    if (body['move'] !== undefined && typeof body['move'] !== 'boolean') throw new HttpError(400, 'move must be true or false')
    return this.passOn(machine, { op: 'connect', path, move: body['move'] === true })
  }

  // PUT /hub/projects/answers/:request {status, body}: the machine's answer.
  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    const params = match('/hub/projects/answers/:request', pathname)
    if (!params || req.method !== 'PUT') throw new HttpError(404, 'Not found')
    const waiting = this.waiting.get(params['request']!)
    if (!waiting || waiting.machine !== machine.toLowerCase()) throw new HttpError(404, 'Nothing was asked under that id')
    const body = await readJson(req)
    const status = body['status']
    if (status !== 200 && status !== 400 && status !== 409) throw new HttpError(400, 'status must be 200, 400 or 409')
    waiting.done({ status, body: body['body'] ?? null })
    return {}
  }
}
