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

import crypto from 'node:crypto'
import type http from 'node:http'
import { HttpError } from './auth.ts'
import { match, readJson } from './http.ts'
import type { Hub } from './hub.ts'
import type { Viewer } from './client-api.ts'

export const PROJECTS_FEATURE = 'projects'
const ASK_MS = 20_000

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

type Answer = { status: number; body: unknown }

export class MachineProjects {
  waitMs = ASK_MS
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

  private async passOn(machine: string, d: Record<string, unknown>) {
    const answer = await this.ask(machine, d)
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
