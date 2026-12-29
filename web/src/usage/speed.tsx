// Speed on the Usage page (docs/telemetry.md, "The speed"): how fast the app answered on each of the owner's devices in
// the last seven days, in words first and in milliseconds beside them. The hub makes the numbers (src/telemetry-speed.ts);
// what is quick and what is slow is said here.

import { useEffect, useState } from 'react'
import type { SpeedCount, SpeedDevice, SpeedId, SpeedReply, SpeedRow } from '../../../src/telemetry-timeline-types.ts'
import { call } from '../api.ts'
import { couldNotRead } from '../failure.ts'
import { refused, useWhenBack } from '../known.ts'
import { lastRead } from '../last-read.ts'
import { Outlines } from '../Outlines.tsx'
import { NotLoaded } from '../NotLoaded.tsx'
import { store, useStore } from '../store.ts'
import { RecordingOff } from './timeline.tsx'
import { numberText } from '../time-format.ts'
import { whileSeen } from '../while-seen.ts'

export const hasSpeed = () => store.data.state?.hub_owner === true && store.data.state.features?.includes('telemetry-speed') === true

const EVERY = 5 * 60_000
const last = lastRead<SpeedReply>('usage-speed')

/** Up to `good` he does not notice it; from `poor` on he does. In ms. */
type What = { label: string; good: number; poor: number }
const WHAT: Record<SpeedId, What> = {
  'open-here': { label: 'Opening a chat seen before', good: 100, poor: 300 },
  'open-kept': { label: 'Opening a chat kept on the device', good: 100, poor: 300 },
  'open-hub': { label: 'Opening a chat from the hub', good: 400, poor: 1000 },
  'start-kept': { label: 'Starting the app', good: 1000, poor: 3000 },
  'start-hub': { label: 'Starting the app, with the hub', good: 1000, poor: 3000 },
  list: { label: 'A list follows the finger', good: 50, poor: 100 },
  wheel: { label: 'A list follows the wheel', good: 17, poor: 100 },
  touch: { label: 'Longest stutter under a finger', good: 17, poor: 50 },
  keyboard: { label: 'Longest stutter as the keyboard comes', good: 17, poor: 50 },
  sheet: { label: 'Opening a menu from below', good: 100, poor: 200 },
  drawer: { label: 'Opening the + drawer', good: 100, poor: 200 },
  mic: { label: 'Starting to record', good: 300, poor: 700 },
}
const COUNTED: Array<[SpeedCount, one: string, more: string]> = [
  ['left', 'chat that never opened', 'chats that never opened'],
  ['older', 'wait for older messages', 'waits for older messages'],
  ['retried', 'load that needed several tries', 'loads that needed several tries'],
  ['failed', 'load that failed', 'loads that failed'],
  ['broken', 'thing that could not be drawn', 'things that could not be drawn'],
]

const time = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`)
type Tone = 'quick' | 'fine' | 'some' | 'slow'
const SAID: Record<Tone, string> = { quick: 'Quick', fine: 'Fine', some: 'Sometimes slow', slow: 'Slow' }
const toneOf = ({ good, poor }: What, mid: number, tenth: number): Tone => (mid > poor ? 'slow' : tenth > poor ? 'some' : mid <= good ? 'quick' : 'fine')
/** Only a change he could feel, not one of a few frames. */
const changed = (mid: number, was: number) => Math.abs(mid - was) >= 8 && Math.abs(mid - was) >= was * 0.2

function Row({ row }: { row: SpeedRow }) {
  const what = WHAT[row.id], { mid, tenth, was, n } = row
  if (!what) return null
  const tone = mid === undefined || tenth === undefined ? null : toneOf(what, mid, tenth)
  return (
    <li>
      <span className="sp-what">{what.label}</span>
      <b className="sp-word" data-tone={tone ?? undefined}>{tone ? SAID[tone] : 'Too few to say'}</b>
      <span className="sp-time num">
        {tone && <>usually {time(mid!)}, one in ten over {time(tenth!)}{was !== undefined && changed(mid!, was) && <>, {time(was)} before that</>} · </>}
        {tone ? `the last ${numberText(n)} times` : n === 1 ? 'once' : `${numberText(n)} times`}
      </span>
    </li>
  )
}

/** What says most stands first on every device, also before there is a number of it. The hub keeps the order of the rest. */
const FIRST = [['open-', 'Opening a chat'], ['start-', 'Starting the app']] as const

function Device({ device }: { device: SpeedDevice }) {
  const { name, rows, counts, wrong } = device, has = (kind: string) => rows.some((r) => r.id.startsWith(kind))
  const also = [wrong && `felt wrong ${wrong === 1 ? 'once' : `${wrong} times`}`, ...COUNTED.map(([id, one, more]) => { const n = counts[id]; return n && `${numberText(n)} ${n === 1 ? one : more}` })].filter(Boolean).join(', ')
  return (
    <section className="ov-section" aria-label={name}>
      <h3>{name}</h3>
      <ul className="sp-rows">
        {FIRST.map(([kind, label]) => has(kind) ? rows.filter((r) => r.id.startsWith(kind)).map((r) => <Row key={r.id} row={r} />) : <li key={kind}><span className="sp-what">{label}</span><b className="sp-word">No numbers yet</b></li>)}
        {rows.filter((r) => !FIRST.some(([kind]) => r.id.startsWith(kind))).map((r) => <Row key={r.id} row={r} />)}
      </ul>
      {also && <p className="us-note">{also[0]!.toUpperCase() + also.slice(1)}.</p>}
    </section>
  )
}

export function Speed() {
  const recording = useStore((d) => d.state?.telemetry === true)
  const [reply, setReply] = useState<SpeedReply | null>(() => last.get()?.value ?? null)
  const [error, setError] = useState<string | null>(null)
  const [again, setAgain] = useState(0)
  useEffect(() => {
    let live = true
    const look = () => void call<SpeedReply>('/client/telemetry/timeline/speed').then((r) => { last.set(r); if (live) (setReply(r), setError(null)) }, (e: unknown) => {
      if (refused(e)) { last.drop(); if (live) setReply(null) }
      if (live) setError(couldNotRead('Couldn’t load the speed.', e))
    })
    const off = [whileSeen(look, EVERY), store.onEvent((type) => void ((type === 'RESYNC' || type === 'TELEMETRY') && look()))]
    return () => { live = false; for (const stop of off) stop() }
  }, [again])
  useWhenBack(error !== null, () => setAgain((n) => n + 1))
  // One he hardly used has nothing to compare.
  const told = reply?.devices.filter((d) => d.rows.some((r) => r.mid !== undefined)) ?? [], few = reply?.devices.filter((d) => !told.includes(d)) ?? []
  return (
    <div className="sp">
      {error && <NotLoaded line={Boolean(reply)} retry={() => setAgain((n) => n + 1)} meanwhile={reply ? null : <Outlines of="quick" label="Loading the speed" />}>{error}</NotLoaded>}
      {!reply ? !error && <Outlines of="quick" label="Loading the speed" /> : <>
        <RecordingOff />
        {(recording || reply.devices.length > 0) && <p className="us-note">The last {reply.days} days</p>}
        {told.map((d) => <Device key={d.name} device={d} />)}
        {recording && !reply.devices.length && <p className="ov-empty" role="status">Nothing recorded</p>}
        {few.length > 0 && <p className="us-note">Hardly used, so too few to say: {few.map((d) => d.name).join(', ')}.</p>}
      </>}
    </div>
  )
}
