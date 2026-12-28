// The agent of a new text channel, as Create Channel plans it (R165; the hub's half is src/channel-agent.ts): which
// computers this server has for it, the folder on one of them, and what the hub says of that folder before anything
// is made. The line that shows it is ChannelAgent.tsx.

import { useCallback, useEffect, useRef, useState } from 'react'
import { projectSlug } from '../../src/project-slug.ts'
import { api, ApiError, type AgentFolder, type Channel, type FolderLook, type MachineProjects, type MachineSummary, type Overwrite } from './api.ts'
import { useWhenBack } from './hub-away.ts'
import { agentIn, machineName, machineOf, nameOfChannel, nameOfUser, store, useStore } from './store.ts'
import { inSentence } from './direction.ts'

/** What he changed himself. `null`: nothing, so the computer comes from the category (without one, from #general) and the folder from the name. */
export type AgentPlan = { machine: string | null; folder: AgentFolder | null } | null
/** Why the hub has nothing to say of the folder. */
export type Refusal = 'offline' | 'silent' | 'elsewhere'

const LOOK_MS = 250
const AGAIN_MS = 5000
const slashed = (dir: string) => (dir.includes('\\') && !dir.includes('/') ? '\\' : '/')
/** The folder and the one it is in: what tells it apart, and fits. */
export const shortPath = (dir: string) => dir.split(/[\\/]/).filter(Boolean).slice(-2).join(slashed(dir))
export const folderName = (dir: string) => dir.split(/[\\/]/).filter(Boolean).at(-1) ?? dir
// Where each computer's new folders go, once it said so: the line shows it before the next answer.
const roots = new Map<string, string>()
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The computers whose agent works in this server, or comes into it with the channel; the hub tells its owner alone. */
const agentMachines = (machines: MachineSummary[], guildId: string) => machines.filter((m) => m.agent_guilds?.includes(guildId) || m.agent_joins?.includes(guildId))
const NO_ONE = 1024n

export function useChannelAgent({ on, guildId, parent, copy, name, overwrites, plan, wanted }: {
  on: boolean; guildId: string; parent?: { id: string } | undefined; copy?: Channel | undefined; name: string; overwrites: Overwrite[] | undefined; plan: AgentPlan
  /** The computer it is opened for, where no category says so. */ wanted?: string | undefined
}) {
  const state = useStore((d) => d.state)
  const machines = useStore((d) => d.machines)
  const offers = on && state?.hub_owner === true && state.features?.includes('channel-agent') === true
  // Under no category the agent of this server's #general is the one that is there: a new hub has no other sign of it.
  const general = !parent && !copy ? state?.channels.find((c) => c.id === state.general_agent?.channel_id && (c.guild_id ?? state.guild.id) === guildId) : undefined
  const its = agentIn(state, parent ? ({ id: '', type: 0, parent_id: parent.id } as Channel) : copy ?? general) ?? wanted ?? null
  const hidden = overwrites?.some((o) => (BigInt(o.deny) & NO_ONE) !== 0n) === true
  const all = offers ? agentMachines(machines, guildId) : []
  const home = all.find((m) => its && same(m.name, its))
  const row = plan ? all.find((m) => m.name === plan.machine) : home
  const target = row ? { machine: row.name, registration: row.registration_id } : null

  // A duplicate works in the folder of the channel it is made from.
  const [source, setSource] = useState<string | null | undefined>(copy ? undefined : null)
  const from = copy && offers && home && !plan ? home.name : null
  useEffect(() => {
    if (!from) return
    let live = true
    void api.machineProjects({ machine: from, registration: home?.registration_id }).then(
      (list) => { if (live) setSource(list.projects.find((p) => p.channel_id === copy!.id)?.directory ?? null) },
      () => { if (live) setSource(null) },
    )
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from])

  const slug = projectSlug(name) || 'new-channel'
  const folder: AgentFolder | null = plan?.folder ?? (copy && !plan ? (source ? { path: source } : null) : { new: slug })
  const [missing, setMissing] = useState<string[]>([])
  const blocked: Refusal | null = row?.online === false ? 'offline' : null
  const finding = !!from && source === undefined
  const agent = row && (folder || finding) && !missing.includes(row.name) ? row : null
  const body = { guild_id: guildId, parent_id: parent?.id ?? copy?.parent_id ?? null, ...(overwrites && { permission_overwrites: overwrites }) }
  const key = agent && target && folder && !blocked && name.trim() ? JSON.stringify([target, folder, body]) : null

  const [answer, setAnswer] = useState<{ key: string; look?: FolderLook; refused?: Refusal } | null>(null)
  const asking = useRef<{ key: string; answer: Promise<{ look?: FolderLook; refused?: Refusal }> } | null>(null)
  const ask = useCallback((again = false) => {
    if (!key || !target || !folder) return null
    if (!again && asking.current?.key === key) return asking.current.answer
    const got = api.checkFolder(target, { ...body, folder }).then(
      (look) => {
        if ('new' in folder) roots.set(target.machine, look.directory.slice(0, -folder.new.length - 1))
        return { look }
      },
      (e: unknown) => {
        const reason = e instanceof ApiError ? e.reason : undefined
        if (reason === 'not-here') setMissing((had) => [...had, target.machine])
        return { refused: ({ offline: 'offline', 'not-here': 'elsewhere', 'registration-changed': 'elsewhere' } as Record<string, Refusal>)[reason ?? ''] ?? ('silent' as const) }
      },
    )
    asking.current = { key, answer: got }
    void got.then((now) => { if (asking.current?.answer === got) setAnswer({ key, ...now }) })
    return got
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  const first = useRef(true)
  useEffect(() => {
    if (!key) return
    const timer = window.setTimeout(() => void ask(), first.current ? 0 : LOOK_MS)
    first.current = false
    return () => window.clearTimeout(timer)
  }, [key, ask])

  const now = answer?.key === key ? answer : null
  // Create stays shut without an answer: asked again by itself, and at once when the hub or he is back.
  const silent = now?.refused === 'silent'
  useWhenBack(silent, () => void ask(true))
  useEffect(() => {
    if (!silent) return
    const timer = window.setTimeout(() => void ask(true), AGAIN_MS)
    return () => window.clearTimeout(timer)
  }, [silent, answer, ask])
  const refused = blocked ?? now?.refused ?? null
  const root = agent && roots.get(agent.name)
  const directory = now?.look?.directory ?? (folder && 'path' in folder ? folder.path : folder && root ? `${root}${slashed(root)}${folder.new}` : folder ? `…/${folder.new}` : null)
  return {
    /** The computers to choose from; none: there is no line. */
    machines: all.filter((m) => !missing.includes(m.name)),
    /** Its computer, or null for a channel without an agent. */
    machine: agent,
    folder,
    directory,
    look: now?.look,
    refused,
    hidden,
    /** Nothing keeps it from being made as the line says it. */
    ready: !agent || !finding && !refused && !taken(folder, now?.look),
    ask,
    target,
  }
}
export type ChannelAgentPlan = ReturnType<typeof useChannelAgent>

/** The folder is there already, though a new one is meant. */
export const taken = (folder: AgentFolder | null, look: FolderLook | undefined) => !!folder && 'new' in folder && !!look && look.state !== 'free'

const person = (id: string) => inSentence(nameOfUser(id) ?? 'Someone')
const and = (names: string[]) => (names.length > 2 ? `${names[0]} and ${names.length - 1} others` : names.join(' and '))
const channels = (list: FolderLook['holds'], guildId: string) => {
  const said = list.map((c) => {
    const name = nameOfChannel(c.channel_id)
    const server = c.guild_id !== guildId && store.data.state?.guilds?.find((g) => g.id === c.guild_id)?.name
    return name ? `${inSentence(`#${name}`)}${server ? ` in ${inSentence(server)}` : ''}` : 'another channel'
  })
  return and(said)
}
/** Whose folder it is and who gets it, where that is more than this one channel. */
export function shares(folder: AgentFolder | null, look: FolderLook | undefined, guildId: string, hidden: boolean): string | null {
  if (!folder || !look) return null
  const there = 'path' in folder
  const people = there ? look.people.map(person) : []
  const readers = there ? look.readers.map(person) : []
  const inIt = look.holds.filter((h) => h.how === 'in'), around = look.holds.filter((h) => h.how === 'around')
  const said = [
    there && look.channels.length ? `Same folder as ${channels(look.channels, guildId)}.`
      : there && inIt.length && (people.length || readers.length) ? `The folder of ${channels(inIt, guildId)} is in it.`
      : around.length && (hidden || people.length) ? `${channels(around, guildId)} can open it too.` : '',
    people.length ? `${and(people)} can then work in it.` : '',
    readers.length ? `${and(readers)} can read along.` : '',
    // Private, and still copied: said also where nobody else is known to read it there.
    look.copied && (hidden || look.copied.readers.length) ? `Also copied to ${look.copied.name ? `${inSentence(`#${look.copied.name}`)} on ` : ''}Discord${look.copied.readers.length ? `, where ${and(look.copied.readers.map(person))} can read it` : ''}.` : '',
  ].filter(Boolean)
  return said.length ? said.join(' ') : null
}

/** What went wrong while it was made, in his words; null: the line itself says it, once it looked again. */
export function notMade(error: unknown, machine: string): string | null {
  const title = machineName(machine)
  const reason = error instanceof ApiError ? error.reason : undefined
  if (reason === 'folder-taken' || reason === 'seen-less') return null
  if (reason === 'offline') return `${title} went offline. Nothing was made.`
  if (reason === 'no-answer') return `${title} did not answer. Nothing was made.`
  if (reason === 'folder-gone') return `That folder is not on ${title} any more.`
  if (reason === 'folder-left') return `The channel was not made. Its folder may be left on ${title}.`
  if (error instanceof ApiError && error.status === 409) return `${title} could not open that folder. Nothing was made.`
  return ''
}

/** The folder a channel's agent works in, and on which computer: as that computer's Kimaki says it, whoever made the channel. */
export function useWorksIn(channel: Channel): { machine: string; directory: string } | null {
  const [found, setFound] = useState<{ channel: string; machine: string; directory: string } | null>(null)
  const machines = useStore((d) => d.machines)
  const guild = channel.guild_id ?? store.data.state?.guild.id
  const its = machineOf(store.data.state, channel)
  const targets = channel.type === 0 && guild ? machines.filter((m) => m.online && m.agent_guilds?.includes(guild)).sort((a, b) => Number(!!its && same(b.name, its)) - Number(!!its && same(a.name, its))) : []
  const key = targets.map((m) => m.name).join()
  useEffect(() => {
    let live = true
    void (async () => {
      for (const m of targets) {
        const list = await api.machineProjects({ machine: m.name, registration: m.registration_id }).catch(() => null)
        if (!live) return
        const directory = list?.projects.find((p) => p.channel_id === channel.id)?.directory
        if (directory) return setFound({ channel: channel.id, machine: m.name, directory })
      }
    })()
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel.id, key])
  return found?.channel === channel.id ? found : null
}

/** The folders of a computer: those of its channels, and those it could add. Read once he looks for one. */
export function useFolders(target: ChannelAgentPlan['target'], open: boolean) {
  const [list, setList] = useState<{ of: string; projects: MachineProjects } | null>(null)
  const of = target && JSON.stringify(target)
  useEffect(() => {
    if (!open || !target || !of) return
    let live = true
    void api.machineProjects(target).then((projects) => { if (live) setList({ of, projects }) }, () => {})
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [of, open])
  if (!list || list.of !== of) return []
  const { projects, candidates } = list.projects
  const found = new Map<string, { path: string; name: string; channel?: string }>()
  for (const p of projects) if (!found.has(p.directory)) found.set(p.directory, { path: p.directory, name: folderName(p.directory), channel: p.channel_id })
  for (const c of candidates ?? []) if (!found.has(c.path)) found.set(c.path, { path: c.path, name: c.name })
  return [...found.values()]
}
