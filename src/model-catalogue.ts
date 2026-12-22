// The last /model catalogue each person was given in each project, so the Model sheet on a device
// that never asked shows it at once (the app still asks the bot, and picks only from its answer).
// Every /model lookup already passes through the hub (/client/autocomplete): its answer is kept as
// the bot sent it, per person (a bot may answer each person differently), project channel and the
// machine whose agents the project is (none for a project outside a machine's category).
// Thread-specific lookups (":current:") are not kept.
//
// Kept in the hub's folder as model-catalogues.json (0600). Dropped with the person.

import fs from 'node:fs'
import path from 'node:path'
import type { Hub } from './hub.ts'
import { writeWhole } from './whole-file.ts'

export type Choice = { name: string; value: string | number } & Record<string, unknown>
type Slot = { at: string; models: Choice[] | null; pages: Record<string, Choice[]>; levels: Record<string, Choice[]> }
// person -> project channel -> machine -> slot
type Saved = Record<string, Record<string, Record<string, Slot>>>
export type Catalogue = Slot & { project: string; machine: string | null; bot: string | null }

const PROJECTS = 30
const LEVEL_LISTS = 40
const MACHINES = 3
const PROVIDER = /^([\w.-]{1,64})\/$/
const MODEL = /^[\w.:-]+\/[\w.:/-]+$/

type Option = { name: string; type: number; value?: string | number | boolean; options?: Option[] }

// Which slot of a project's catalogue a /model lookup fills, or null when it is not kept.
export function slotOf(focused: string, options: Option[]): { kind: 'models' } | { kind: 'page'; provider: string } | { kind: 'levels'; model: string } | null {
  const value = (name: string) => options.find((o) => o.name === name)?.value
  if (focused === 'model') {
    const query = value('model')
    if (query === undefined || query === '') return { kind: 'models' }
    const provider = typeof query === 'string' ? PROVIDER.exec(query) : null
    return provider ? { kind: 'page', provider: provider[1]! } : null
  }
  if (focused === 'variant') {
    const model = value('model')
    if (typeof model === 'string' && MODEL.test(model)) return { kind: 'levels', model }
    if (model === undefined) return null
  }
  return null
}

export class ModelCatalogues {
  private readonly file: string

  constructor(private readonly hub: Hub) {
    this.file = path.join(hub.options.paths.root, 'model-catalogues.json')
  }

  // The project a channel's /model answers for: a thread's parent, else the channel itself, and
  // the machine whose category it is in ('' when it is in none: a default or renamed category).
  async projectOf(channelId: string): Promise<{ project: string; machine: string } | null> {
    const prisma = this.hub.twin.prisma
    const channel = await prisma.channel.findUnique({ where: { id: channelId }, select: { id: true, parentId: true, type: true } })
    if (!channel) return null
    const thread = channel.type === 10 || channel.type === 11 || channel.type === 12
    const project = thread ? await prisma.channel.findUnique({ where: { id: channel.parentId ?? '' }, select: { id: true, parentId: true } }) : channel
    if (!project) return null
    const category = project.parentId ? await prisma.channel.findUnique({ where: { id: project.parentId }, select: { name: true, type: true, guildId: true } }) : null
    const machine = category?.type === 4 ? this.hub.sessions.machineOf(category.name ?? '', category.guildId) : null
    return { project: project.id, machine: machine ?? '' }
  }

  async record(userId: string, channelId: string, name: string, focused: string, options: Option[], choices: Choice[]) {
    if (name !== 'model' || !choices.length) return
    const slot = slotOf(focused, options)
    if (!slot) return
    const where = await this.projectOf(channelId)
    if (!where) return
    const saved = this.saved()
    const projects = (saved[userId] ??= {})
    const machines = (projects[where.project] ??= {})
    const at = new Date().toISOString()
    const s = (machines[where.machine] ??= { at, models: null, pages: {}, levels: {} })
    s.at = at
    if (slot.kind === 'models') s.models = choices
    else if (slot.kind === 'page') s.pages[slot.provider] = choices
    else {
      delete s.levels[slot.model]
      s.levels[slot.model] = choices
      for (const model of Object.keys(s.levels).slice(0, -LEVEL_LISTS)) delete s.levels[model]
    }
    prune(machines, MACHINES)
    prune(projects, PROJECTS, (m) => latest(Object.values(m)))
    this.write(saved)
  }

  // The newest catalogue kept for this person in the channel's project, or null.
  async get(userId: string, channelId: string): Promise<Catalogue | null> {
    const where = await this.projectOf(channelId)
    if (!where) return null
    const machines = this.saved()[userId]?.[where.project]
    const slot = machines?.[where.machine]
    if (!slot) return null
    const machine = where.machine || null
    return { project: where.project, machine, bot: machine, ...slot }
  }

  forget(userId: string) {
    const saved = this.saved()
    if (!(userId in saved)) return
    delete saved[userId]
    this.write(saved)
  }

  private saved(): Saved {
    try {
      const value = JSON.parse(fs.readFileSync(this.file, 'utf8')) as unknown
      return value && typeof value === 'object' ? (value as Saved) : {}
    } catch {
      return {}
    }
  }

  private write(value: Saved) {
    writeWhole(this.file, JSON.stringify(value), { made: true })
  }
}

const latest = (slots: Slot[]) => slots.reduce((a, s) => (s.at > a ? s.at : a), '')

function prune<T>(record: Record<string, T>, keep: number, at: (v: T) => string = (v) => (v as Slot).at) {
  const keys = Object.keys(record)
  if (keys.length <= keep) return
  for (const key of keys.sort((a, b) => at(record[b]!).localeCompare(at(record[a]!))).slice(keep)) delete record[key]
}
