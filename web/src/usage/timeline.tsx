// Timeline on the Usage page (docs/telemetry.md): when each of the owner's devices was used, day by day, where the app was
// slow, away or felt wrong, and what he did then, in plain words. The hub reads its record and tells sums and words
// (src/telemetry-timeline.ts); no control is named here.

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react'
import type { Span, TimelineCount, TimelineDay, TimelineDays, TimelineLane, TimelineLines } from '../../../src/telemetry-timeline-types.ts'
import { call } from '../api.ts'
import { couldNotRead } from '../failure.ts'
import { Empty } from '../Empty.tsx'
import { Icon } from '../icons.tsx'
import { known, refused, useHubGone, useWhenBack } from '../known.ts'
import { lastRead } from '../last-read.ts'
import { Outlines } from '../Outlines.tsx'
import { NotLoaded } from '../NotLoaded.tsx'
import { sessionActions } from '../session-actions.ts'
import { store, useStore } from '../store.ts'
import { motion } from '../text.ts'
import { clock, clockSeconds, dayMonth, formatted, hourCycle } from '../time-format.ts'
import { useTimes } from '../day-turn.ts'
import { whileSeen } from '../while-seen.ts'
import { fits } from '../window-fits.ts'

export const hasTimeline = () => store.data.state?.hub_owner === true && store.data.state.features?.includes('telemetry-timeline') === true

const DAYS = 30, HOUR = 3_600_000, LEAST = 6 * HOUR, EVERY = 60_000
const BEFORE_WRONG = 12_000
const ROUTE = '/client/telemetry/timeline'
const strips = lastRead<TimelineDays>('usage-timeline'), lastDay = lastRead<TimelineDay>('usage-timeline-day')
const read = known<TimelineDay>(DAYS)

/** Where each of the last thirty days begins in his zone, and the end of today. */
function edges(now = new Date()) {
  return Array.from({ length: DAYS + 1 }, (_, i) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - DAYS + 1 + i).getTime())
}
const dayOf = (since: number) => {
  const last = lastDay.get()?.value
  return read.get(String(since)) ?? (last?.since === since ? last : null)
}
const dayName = (since: number, short = false) => (short ? dayMonth(since) : formatted(new Date(since), 'namedDay'))
const long = (minutes: number) => (minutes < 1 ? 'under a minute' : [Math.floor(minutes / 60) && `${Math.floor(minutes / 60)} h`, minutes % 60 && `${minutes % 60} min`].filter(Boolean).join(' '))
const hourText = (t: number) => (hourCycle().hour12 ? formatted(new Date(t), 'hour') : clock(t))
const at = (left: number, width?: number): CSSProperties => ({ left: `${left * 100}%`, ...(width !== undefined && { width: `${width * 100}%` }) })

/** The arrows go from one to the next in it; Tab goes on. */
function arrows(e: KeyboardEvent<HTMLElement>, press: boolean) {
  const all = [...e.currentTarget.querySelectorAll('button')], i = all.indexOf(e.target as HTMLButtonElement)
  const to = all[{ ArrowLeft: Math.max(0, i - 1), ArrowRight: Math.min(all.length - 1, i + 1), Home: 0, End: all.length - 1 }[e.key] ?? -1]
  if (i < 0 || !to || e.altKey || e.metaKey || e.ctrlKey) return
  e.preventDefault()
  to.focus()
  if (press) to.click()
}

function Strip({ days, picked, onPick }: { days: TimelineDays['days']; picked: number; onPick: (since: number) => void }) {
  const sums = days.map((d) => d.devices.reduce((sum, x) => sum + x.minutes, 0)), most = Math.max(1, ...sums)
  return (
    <>
      <div className="tl-strip" role="radiogroup" aria-label="Day" onKeyDown={(e) => arrows(e, true)}>
        {days.map((d, i) => {
          const said = `${dayName(d.since)}, ${d.devices.length ? long(sums[i]!) : 'nothing recorded'}`
          return (
            <button key={d.since} type="button" role="radio" aria-checked={d.since === picked} aria-label={said} title={said} tabIndex={d.since === picked ? 0 : -1} onClick={() => onPick(d.since)}>
              <i data-measure="use" style={{ height: `${d.devices.length ? Math.max(4, (sums[i]! / most) * 100) : 0}%` }} />
            </button>
          )
        })}
      </div>
      <div className="tl-ends num" aria-hidden="true"><span>{dayName(days[0]!.since, true)}</span><span>Today</span></div>
    </>
  )
}

type Open = Span & { lane: string; name: string; wrong?: number }

function Lane({ lane, from, to, ticks, open, onOpen }: { lane: TimelineLane; from: number; to: number; ticks: number[]; open: Open | null; onOpen: (open: Open) => void }) {
  const x = (t: number) => (t - from) / (to - from), wide = (s: Span) => at(x(s.from), x(s.to) - x(s.from))
  const all = [...lane.used.map((s) => ({ ...s, wrong: undefined })), ...lane.wrong.map((t) => ({ from: t - BEFORE_WRONG, to: t, wrong: t }))].sort((a, b) => (a.wrong ?? a.from) - (b.wrong ?? b.from))
  const is = (s: (typeof all)[number]) => open?.lane === lane.id && open.wrong === s.wrong && (s.wrong !== undefined || open.from === s.from)
  const show = (s: (typeof all)[number]) => onOpen({ ...s, lane: lane.id, name: lane.name })
  // A stretch of a few minutes is thinner than a finger: the press takes what is nearest to it, a mark before what it stands on.
  const press = (e: MouseEvent<HTMLElement>) => {
    const button = (e.target as Element).closest('button')
    if (button && e.detail === 0) return show(all[Number(button.dataset['i'])]!)
    const box = e.currentTarget.getBoundingClientRect(), here = e.clientX - box.left, px = (t: number) => x(t) * box.width
    const far = (s: (typeof all)[number]) => (s.wrong !== undefined ? Math.abs(here - px(s.wrong)) : Math.max(0, px(s.from) - here, here - px(s.to)))
    const near = (wrong: boolean, most: number) => all.filter((s) => (s.wrong !== undefined) === wrong && far(s) <= most).sort((a, b) => far(a) - far(b))[0]
    // A mark stands over the stretch it is of: the upper half of the lane is its own first, the lower half the stretch's.
    const mark = near(true, fits('(pointer: coarse)') ? 16 : 8), used = near(false, 22)
    const found = e.clientY - box.top < box.height * 0.4 ? mark ?? used : used ?? mark
    if (found) show(found)
  }
  const stop = Math.max(0, all.findIndex(is))
  return (
    <div className="tl-lane" role="group" aria-label={lane.name}>
      <div className="tl-name"><span title={lane.name} dir="auto">{lane.name}</span><small className="num">{long(lane.minutes)}</small></div>
      <div className="tl-track" onClick={press} onKeyDown={(e) => arrows(e, false)}>
        {ticks.map((t) => <i key={t} className="tl-hour" style={at(x(t))} />)}
        {all.map((s, i) => s.wrong === undefined
          ? <button key={s.from} type="button" className="tl-used" data-measure="use" data-i={i} tabIndex={i === stop ? 0 : -1} aria-pressed={is(s)} style={wide(s)} aria-label={`${clock(s.from)} to ${clock(s.to)}`} title={`${clock(s.from)} to ${clock(s.to)}`} />
          : <button key={`wrong ${s.wrong}`} type="button" className="tl-wrong" data-i={i} tabIndex={i === stop ? 0 : -1} aria-pressed={is(s)} style={at(x(s.wrong))} aria-label={`Felt wrong at ${clock(s.wrong)}`} title={`Felt wrong at ${clock(s.wrong)}`} />)}
        {lane.offline.map((s) => <i key={s.from} className="tl-offline" style={wide(s)} />)}
        {lane.slow.map((s) => <i key={s.from} className="tl-slow" style={wide(s)} />)}
      </div>
    </div>
  )
}

/** The hours in which something was, six at least, and the full hours to write under them. */
function hours(day: TimelineDay, end: number) {
  const all = day.lanes.flatMap((l) => [...l.used, ...l.offline, ...l.wrong.map((t) => ({ from: t, to: t }))])
  const full = (t: number, up: boolean) => { const d = new Date(t); if (up && d.getMinutes() + d.getSeconds() + d.getMilliseconds() > 0) d.setHours(d.getHours() + 1); return d.setMinutes(0, 0, 0) }
  let from = Math.max(day.since, full(Math.min(...all.map((s) => s.from)), false)), to = Math.min(end, full(Math.max(...all.map((s) => s.to)), true))
  if (to - from < LEAST) { to = Math.min(end, from + LEAST); from = Math.max(day.since, to - LEAST) }
  const step = [1, 2, 3, 4, 6].find((n) => (to - from) / HOUR / n <= 6) ?? 6
  const ticks: number[] = []
  for (let t = from; t <= to; t += HOUR) if (t === to ? (new Date(t).getHours() || 24) % step === 0 : new Date(t).getHours() % step === 0) ticks.push(t)
  return { from, to, ticks }
}

function Did({ open }: { open: Open }) {
  const [told, setTold] = useState<TimelineLines | null>(null)
  const [error, setError] = useState<string | null>(null)
  const live = useRef(true), box = useRef<HTMLElement>(null)
  const more = (skip: number) => {
    setError(null)
    call<TimelineLines>(`${ROUTE}/lines?device=${encodeURIComponent(open.lane)}&since=${open.from}&until=${open.to}&skip=${skip}`).then(
      (r) => live.current && setTold((now) => ({ total: r.total, lines: [...(skip && now ? now.lines : []), ...r.lines] })),
      (e: unknown) => live.current && setError(couldNotRead('Couldn’t load what happened.', e)),
    )
  }
  useEffect(() => {
    live.current = true
    more(0)
    // Under the lanes, which can fill a small screen.
    box.current?.scrollIntoView({ block: 'nearest', behavior: motion() })
    return () => void (live.current = false)
  }, [])
  const time = open.wrong === undefined ? clock : clockSeconds
  const alone = open.wrong !== undefined && told?.lines.every((l) => l.tone === 'wrong')
  return (
    <section ref={box} className="ov-section tl-did" aria-label="What happened">
      <h3>{open.wrong === undefined ? `${clock(open.from)} to ${clock(open.to)}` : `Felt wrong at ${clock(open.wrong)}`} <span className="num">{open.name}</span></h3>
      {open.wrong !== undefined && <p className="us-note">{alone ? 'Nothing was recorded in the 12 seconds before.' : 'The 12 seconds before.'}</p>}
      {!told && !error && <Outlines of="moment" label="Loading what happened" />}
      {told && !alone && <ol className="tl-lines">{told.lines.map((l, i) => <li key={i} data-tone={l.tone}><time className="num" data-same={(i > 0 && time(told.lines[i - 1]!.at) === time(l.at)) || undefined}>{time(l.at)}</time><span>{l.text}</span></li>)}</ol>}
      {told?.total === 0 && <p className="us-note">Nothing to tell of it.</p>}
      {error ? <NotLoaded line reads={() => more(told?.lines.length ?? 0)} meanwhile={told ? null : <Outlines of="moment" label="Loading what happened" />}>{error}</NotLoaded>
        : told && told.lines.length < told.total && <button type="button" className="link-button tl-more" onClick={() => more(told.lines.length)}>Show more</button>}
    </section>
  )
}

function Counts({ title, of, bars }: { title: string; of: TimelineCount[]; bars?: boolean }) {
  if (!of.length) return null
  return (
    <section className="ov-section" aria-label={title}>
      <h3>{title}</h3>
      <ol className="tl-counts">{of.map((c) => (
        <li key={c.what}><span title={c.what} dir="auto">{c.what}</span><b className="num">{c.n}</b>{bars && <span className="us-bar" data-measure="use" aria-hidden="true"><i style={{ width: `${(c.n / of[0]!.n) * 100}%` }} /></span>}</li>
      ))}</ol>
    </section>
  )
}

function Day({ day, until }: { day: TimelineDay; until: number }) {
  const [open, setOpen] = useState<Open | null>(null)
  if (!day.lanes.length) return <p className="ov-empty tl-none" role="status">Nothing recorded</p>
  const { from, to, ticks } = hours(day, until), has = (what: 'wrong' | 'slow' | 'offline') => day.lanes.some((l) => l[what].length)
  return (
    <>
      <div className="tl-lanes">
        {day.lanes.map((l) => <Lane key={l.id} lane={l} from={from} to={to} ticks={ticks} open={open} onOpen={setOpen} />)}
        <div className="tl-hours num" aria-hidden="true">{ticks.map((t) => { const x = (t - from) / (to - from); return <span key={t} style={at(x)} data-end={x < 0.03 ? 'first' : x > 0.97 ? 'last' : undefined}>{hourText(t)}</span> })}</div>
      </div>
      {(has('wrong') || has('slow') || has('offline')) && <p className="tl-key">{has('wrong') && <span className="wrong">Felt wrong</span>}{has('slow') && <span className="slow">Slow</span>}{has('offline') && <span className="offline">Offline</span>}</p>}
      {open && <Did key={`${open.lane} ${open.from} ${open.wrong}`} open={open} />}
      <Counts title="Most used this day" of={day.most} bars />
      <Counts title="Pressed twice, nothing happened" of={day.again} />
    </>
  )
}

/** Where recording is turned on. */
const toRecording = () => sessionActions.settings?.('privacy')

/** Why nothing new comes, and where it is turned on: for each page of what his devices record. */
export function RecordingOff() {
  const recording = useStore((d) => d.state?.telemetry === true)
  return recording ? null : <p className="us-note tl-off">Recording is off. <button type="button" className="link-button" onClick={toRecording}>Open Settings</button></p>
}

/** Nothing was ever recorded: that, and where it is turned on. */
export function NothingRecorded({ children }: { children: string }) {
  const recording = useStore((d) => d.state?.telemetry === true)
  return recording ? <Empty icon="poll" title="Nothing recorded yet">{children}</Empty>
    : <Empty icon="poll" title="Recording is off" action={<button type="button" className="button" onClick={toRecording}>Open Settings</button>}>{children}</Empty>
}

export function Timeline() {
  useTimes()
  // null: today, also once midnight has passed.
  const [picked, setPicked] = useState<number | null>(null)
  const [days, setDays] = useState<TimelineDays['days'] | null>(() => strips.get()?.value.days ?? null)
  const [told, setDay] = useState<TimelineDay | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [again, setAgain] = useState(0)
  const all = edges(), today = all[DAYS - 1]!
  // A day that has left the thirty while the page stood open is no longer there.
  const at = picked !== null && all.indexOf(picked) >= 0 ? all.indexOf(picked) : DAYS - 1, since = all[at]!, until = all[at + 1]!
  const day = told?.since === since ? told : dayOf(since)
  useEffect(() => {
    let live = true
    const look = () => void Promise.all([
      call<TimelineDays>(`${ROUTE}?days=${edges().join(',')}`).then((r) => { strips.set(r); if (live) setDays(r.days) }),
      call<TimelineDay>(`${ROUTE}/day?since=${since}&until=${until}`).then((r) => { read.set(String(since), r); if (since === today) lastDay.set(r); if (live) setDay(r) }),
    ]).then(() => live && setError(null), (e: unknown) => {
      if (refused(e)) { strips.drop(); lastDay.drop(); read.drop(String(since)); if (live) (setDays(null), setDay(null)) }
      if (live) setError(couldNotRead('Couldn’t load the timeline.', e))
    })
    const off = [whileSeen(look, EVERY), store.onEvent((type) => void ((type === 'RESYNC' || type === 'TELEMETRY') && look()))]
    return () => { live = false; for (const stop of off) stop() }
  }, [since, until, today, again])
  useWhenBack(error !== null, () => setAgain((n) => n + 1))
  const failed = error && <NotLoaded line={Boolean(days)} retry={() => setAgain((n) => n + 1)} meanwhile={days ? null : <Outlines of="days" label="Loading the timeline" />}>{error}</NotLoaded>
  const gone = useHubGone()
  const pick = (to: number) => setPicked(to === today ? null : to)
  const shown = days && all.slice(0, DAYS).map((s) => days.find((d) => d.since === s) ?? { since: s, devices: [] })
  if (shown && !failed && shown.every((d) => !d.devices.length)) return <NothingRecorded>What you did on each device shows here.</NothingRecorded>
  const sum = shown?.[at]?.devices.reduce((n, d) => n + d.minutes, 0)
  return (
    <div className="tl">
      <RecordingOff />
      {failed}
      {!shown ? !error && <Outlines of="days" label="Loading the timeline" /> : (
        <>
          <Strip days={shown} picked={since} onPick={pick} />
          <div className="tl-head">
            <button type="button" className="icon-button" aria-label="Day before" disabled={at === 0} onClick={() => pick(all[at - 1]!)}><Icon name="back" /></button>
            <button type="button" className="icon-button" aria-label="Day after" disabled={at === DAYS - 1} onClick={() => pick(all[at + 1]!)}><Icon name="chevron" /></button>
            <h3 aria-live="polite">{since === today ? 'Today' : dayName(since)} {shown[at]!.devices.length > 0 && <span key={since} className="num">{long(sum!)}</span>}</h3>
          </div>
          {day ? <Day key={since} day={day} until={until} /> : (!error || gone) && <Outlines of="lane" label="Loading the day" />}
        </>
      )}
    </div>
  )
}
