// The live copies of the hub on other machines (src/replica-status.ts). Each is one line on the card of the machine that
// holds it, and counts on the Machines button while it is old or failed its test restore. One that works needs no page.
// "Backup" is the nightly one alone (SettingsBackup.tsx), which is said here only when he must see to it.

import { useEffect, useReducer, useState } from 'react'
import { api } from './api.ts'
import { AskAgent, type Ask } from './AskAgent.tsx'
import { useBackupWords } from './backup-words.ts'
import { knownBackup, useKnown } from './known.ts'
import { lastRead } from './last-read.ts'
import { goTo } from './layers.ts'
import { Unread } from './LoadingRows.tsx'
import { store, useMachineName, useStore } from './store.ts'
import { dateTime } from './time-format.ts'
import { whileSeen } from './while-seen.ts'
import { copyTrouble, replicaAge, type ReplicaSamples, type Stopped } from '../../src/replica-health.ts'

type Copy = ReplicaSamples[string]
type Machine = { name: string; online?: boolean | null }

// Age is computed on the hub clock. Share one refresh while any line is on screen.
const watchers = new Set<() => void>()
let unwatch: () => void
const refresh = () => {
  if (store.data.state?.hub_owner === false) return
  for (const redraw of watchers) redraw()
  void store.loadServices().catch(() => {})
}
function watch(redraw: () => void) {
  watchers.add(redraw)
  if (watchers.size === 1) unwatch = whileSeen(refresh, 30_000)
  return () => {
    watchers.delete(redraw)
    if (!watchers.size) unwatch()
  }
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const machineOf = (machines: readonly Machine[], name: string) => machines.find((m) => same(m.name, name))
/** Copies on a machine that is not in the list of machines: they are said under it. */
const elsewhere = (replicas: ReplicaSamples | undefined, machines: readonly Machine[]) => Object.keys(replicas ?? {}).filter((name) => !machineOf(machines, name)).sort()

function span(seconds: number) {
  const [n, word] = seconds < 60 ? [seconds, 'second'] : seconds < 3600 ? [Math.floor(seconds / 60), 'minute'] : seconds < 86_400 ? [Math.floor(seconds / 3600), 'hour'] : [Math.floor(seconds / 86_400), 'day']
  return `${n} ${word}${n === 1 ? '' : 's'}`
}
function day(at: number) {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000)
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`
}

const NONE: string[] = []
/** The machines whose copy needs him now. While the app itself is offline nothing new can be known, so nothing is called old. */
export function useCopyTrouble() {
  const [, tick] = useReducer((n: number) => n + 1, 0)
  const some = useStore((d) => !!d.replicas && Object.keys(d.replicas).length > 0)
  useEffect(() => some ? whileSeen(tick, 60_000) : undefined, [some])
  // Every report brings new ages, and mostly the same names.
  return useStore(({ replicas, machines, eventsClosed, online }) => {
    if (!replicas || (eventsClosed && !online)) return NONE
    const now = performance.now()
    return Object.entries(replicas).filter(([name, copy]) => copyTrouble(copy, replicaAge(copy, now), machineOf(machines, name)?.online !== false)).map(([name]) => name)
  }, (a, b) => a.join('\n') === b.join('\n'))
}

const limit = (s: Stopped) => (s.why === 'limit' ? `over its ${Math.round(s.bytes / 1e8) / 10} GB limit` : '')

// Why none comes while its sender goes on trying.
const WAITS: Partial<Record<Stopped['why'], string>> = { disk: 'the disk there is full', away: 'it does not answer', failed: 'the last try failed' }
const sentence = (words: string) => `${words[0]!.toUpperCase()}${words.slice(1)}.`

function CopyLine({ name, copy, online, away, named }: { name: string; copy: Copy; online: boolean; away: boolean; named?: boolean }) {
  const machineName = useMachineName()
  const seconds = replicaAge(copy, performance.now())
  const trouble = away ? null : copyTrouble(copy, seconds, online)
  const on = machineName(name)
  const what = named ? `Live copy on ${on}` : 'Live copy'
  const { stopped } = copy, off = stopped?.why === 'off', waits = stopped && WAITS[stopped.why]
  const old = trouble === 'old', last = seconds === null ? '' : `last copy ${span(seconds)} old`
  const bold = trouble === 'none' ? `${what} has not arrived yet.` : old ? `${what} is ${span(seconds!)} old.` : trouble === 'unproven' ? `${what} failed its test restore.` : trouble === 'stopped' ? `${what} has stopped,` : what
  const proof = copy.verify
  const rest = trouble === 'stopped' ? [limit(stopped!), last].filter(Boolean).join(', ')
    : trouble ? (waits ? sentence(waits) : trouble === 'unproven' ? `It is ${span(seconds!)} old.` : '')
    : off ? ['switched off', last].filter(Boolean).join(', ')
    : waits && seconds !== null ? `${span(seconds)} old, waiting: ${waits}`
    : `${seconds === null ? 'not seen yet' : `${span(seconds)} old`}${away ? ' when last seen' : ''}${proof?.ok ? `, test restore passed ${day(proof.at)}` : ', not tested yet'}`
  const ask = (): Ask => ({
    threads: store.data.services?.find((s) => s.unit === copy.unit)?.threads ?? [],
    text: `The live copy of the hub on ${on} ${trouble === 'none' ? 'has never arrived' : trouble === 'stopped' ? `has stopped, ${limit(stopped!)}` : old ? `is ${span(seconds!)} old` : 'failed its last test restore'}${waits ? `: ${waits}` : ''}. Find the cause and fix it, then check that a new copy arrives and restores.`,
    ...(copy.unit && { read: `Look at ${copy.unit}${copy.cutAt ? `, last copy ${dateTime(copy.cutAt)}` : ''}.` }),
  })
  return (
    <div className={`db-copy${trouble ? ' bad' : ''}`} data-copy={name}>
      <i className={`st ${trouble ? 'failed' : waits ? 'waiting' : away || off || !online ? 'idle' : 'ok'}`} aria-hidden="true" />
      <span title={copy.cutAt ? dateTime(copy.cutAt) : undefined}><b>{bold}</b> {rest}</span>
      {trouble && <AskAgent ask={ask} />}
    </div>
  )
}

const holders = lastRead<string[]>('copies', () => (store.data.replicas ? Object.keys(store.data.replicas) : undefined))
/** The copy a machine holds, on its card; without `machine`, those on machines the list does not have. */
export function HubCopies({ machine }: { machine?: string }) {
  const replicas = useStore((d) => d.replicas)
  const machines = useStore((d) => d.machines)
  const away = useStore((d) => Boolean(d.eventsClosed) && !d.online)
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const names = machine ? Object.keys(replicas ?? {}).filter((name) => same(name, machine)) : elsewhere(replicas, machines)
  const active = names.length > 0
  useEffect(() => active ? watch(redraw) : undefined, [active])
  // A machine that held one keeps the room of its line until the hub says how old it is.
  if (!replicas && machine && holders.get()?.value.some((name) => same(name, machine))) return <div className="db-copy" aria-hidden="true"><i className="st idle" /><span><Unread of="Live copy 4 minutes old, test restore passed today" /></span></div>
  if (!replicas || !active) return null
  return <>{names.map((name) => <CopyLine key={name} name={name} copy={replicas[name]!} online={machineOf(machines, name)?.online !== false} away={away} named={!machine} />)}</>
}

/** The hub's own backup, once it failed or the chosen place has long had none: why, and the way to its page. */
export function FailedBackup() {
  const offered = useStore((d) => d.state?.hub_owner !== false && d.state?.features?.includes('backup') === true)
  const [now, setNow] = useState(() => knownBackup.get('') ?? null)
  useKnown(knownBackup, '', now)
  useEffect(() => offered ? whileSeen(() => void api.backup().then(setNow, () => {}), 600_000) : undefined, [offered])
  const { trouble } = useBackupWords(offered ? now : null)
  return <>{trouble.map(({ said, why }) => (
    <div key={said} className="db-copy bad">
      <i className="st failed" aria-hidden="true" />
      <span><b>{said}</b> {why}</span>
      <button type="button" className="button to-backup" aria-label="Open Settings, Backup" onClick={() => goTo('#/settings/backup')}>Open</button>
    </div>
  ))}</>
}
