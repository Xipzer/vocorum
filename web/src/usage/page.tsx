// The Usage page (#/x/usage), the hub owner's alone: what the hub has counted over the last
// 7, 14 or 30 days, the switch that starts and stops the counting, and the button that clears it.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useStore } from '../store.ts'
import { call } from '../api.ts'
import { Dialog } from '../Dialog.tsx'
import { FormError } from '../ErrorNote.tsx'
import { NotLoaded } from '../NotLoaded.tsx'
import { known, refused, useWhenBack } from '../known.ts'
import { Outlines } from '../Outlines.tsx'
import { couldNotRead, failureText } from '../failure.ts'
import { Icon, type IconName } from '../icons.tsx'
import { ChannelsButton } from '../ChannelsButton.tsx'
import { useRowsGlide } from '../rows-glide.ts'
import { Switch } from '../Switch.tsx'
import { Waits } from '../WaitRing.tsx'
import { RANGES, type UsageReport } from '../../../src/usage/allow.ts'
import { actionName, perDay, share, spent, startedText, surfaceName } from '../../../src/usage/report.ts'
import { addedSurfaces, flushNow } from './observer.ts'
import { Plans } from './plans-view.tsx'
import { PushesHere } from '../PushesHere.tsx'
import { onUsageView, setCounting, takeUsageView, useUsageState } from './state.ts'
import { hasSpeed, Speed } from './speed.tsx'
import { hasTimeline, Timeline } from './timeline.tsx'

type Range = (typeof RANGES)[number]

// Limits first: what the page is for. What the owner uses of the app itself is its second view.
const VIEWS = [['plans', 'Limits'], ['activity', 'Activity'], ['timeline', 'Timeline'], ['speed', 'Speed']] as const
type View = (typeof VIEWS)[number][0]

const kept = known<UsageReport>()

const SIGNS: Record<string, IconName> = { phone: 'handset', tablet: 'tablet', desktop: 'monitor' }

// What he had in front, and what he watched beside it in the same colour, dimmer.
function Bar({ front, watched = 0, whole }: { front: number; watched?: number; whole: number }) {
  const width = (part: number) => `${whole > 0 ? Math.max(part > 0 ? 1 : 0, (part / whole) * 100) : 0}%`
  return (
    <span className="us-bar" data-measure="use" aria-hidden="true">
      <i style={{ width: width(front) }} />
      {watched > 0 && <i className="watched" style={{ width: width(watched) }} />}
    </span>
  )
}

// head: a name, then number columns; '' is the bar. A name ending in '/day' is a per-day column
// (hidden on a phone, where the totals take the room).
function Table({ label, head, children }: { label: string; head: string[]; children: ReactNode }) {
  return (
    <div className="us-scroll">
      <table className={`us-table${head.length > 5 ? ' wide' : ''}`} aria-label={label}>
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={i} scope="col" className={i === 0 ? undefined : !h ? 'bar' : h.endsWith('/day') ? 'n per' : 'n'}>
                {(h === 'In use' || h === 'In view') && <i className={`us-key${h === 'In view' ? ' watched' : ''}`} data-measure="use" />}
                {h.endsWith('/day') ? 'Per day' : h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <div className="ov-section">
      <h3>{title}</h3>
      {note && <p className="us-note">{note}</p>}
      {children}
    </div>
  )
}

function Tables({ report }: { report: UsageReport }) {
  const added = addedSurfaces()
  const all = report.total.dwell + report.total.watch
  const most = Math.max(1, ...report.surfaces.map((s) => s.dwell + s.watch))
  const mostActed = Math.max(1, ...report.actions.map((a) => a.n))
  const split = (t: { dwell: number; watch: number }) => (
    <>
      <td className="n num">{spent(t.dwell)}</td>
      <td className="n num quiet">{t.watch ? spent(t.watch) : ''}</td>
      <td className="n num">{share(t.dwell + t.watch, all)}%</td>
      <td className="bar"><Bar front={t.dwell} watched={t.watch} whole={all} /></td>
    </>
  )
  return (
    <>
      <Section title="Where the time goes" note="In use: you work in it. In view: on screen while you work elsewhere.">
        <Table label="Where the time goes" head={['Where', 'Opens', 'Opens/day', 'In use', 'In use/day', 'In view', '']}>
          {report.surfaces.map((s) => (
            <tr key={s.surface}>
              <th scope="row">{surfaceName(s.surface, added)}</th>
              <td className="n num">{s.opens}</td>
              <td className="n num quiet per">{perDay(s.opens, report.counted)}</td>
              <td className="n num">{s.dwell ? spent(s.dwell) : ''}</td>
              <td className="n num quiet per">{s.dwell ? spent(s.dwell / Math.max(1, report.counted)) : ''}</td>
              <td className="n num quiet">{s.watch ? spent(s.watch) : ''}</td>
              <td className="bar">{s.dwell + s.watch > 0 && <Bar front={s.dwell} watched={s.watch} whole={most} />}</td>
            </tr>
          ))}
        </Table>
      </Section>
      {all > 0 && (
        <Section title="Window width">
          <Table label="Window width" head={['Width', 'In use', 'In view', 'Share', '']}>
            {report.viewports.map((v) => (
              <tr key={v.viewport}>
                <th scope="row" className="num">{v.viewport === 'phone' ? 'Phone' : `${v.viewport} px`}</th>
                {split(v)}
              </tr>
            ))}
          </Table>
        </Section>
      )}
      {all > 0 && (
        <Section title="Devices">
          <Table label="Devices" head={['Device', 'In use', 'In view', 'Share', '']}>
            {report.devices.map((d) => (
              <tr key={d.device}>
                <th scope="row"><span className="us-device"><Icon name={SIGNS[d.device] ?? 'monitor'} size={16} />{d.device[0]!.toUpperCase() + d.device.slice(1)}</span></th>
                {split(d)}
              </tr>
            ))}
          </Table>
        </Section>
      )}
      {report.actions.length > 0 && (
        <Section title="Top actions">
          <Table label="Top actions" head={['Action', 'Count', 'Per day', '']}>
            {report.actions.map((a) => (
              <tr key={`${a.surface} ${a.action}`}>
                <th scope="row">
                  {surfaceName(a.surface, added)} <span className="quiet">{actionName(a.action)}</span>
                </th>
                <td className="n num">{a.n}</td>
                <td className="n num quiet">{perDay(a.n, report.counted)}</td>
                <td className="bar"><Bar front={a.n} whole={mostActed} /></td>
              </tr>
            ))}
          </Table>
        </Section>
      )}
    </>
  )
}

export function UsagePage({ onMenu, onOpen }: { onMenu: () => void; onOpen: (id: string) => void }) {
  const state = useUsageState()
  const timeline = useStore(hasTimeline), speed = useStore(hasSpeed), offered = (view: View) => (view === 'timeline' ? timeline : view === 'speed' ? speed : true)
  const [asked, setView] = useState<View>(() => takeUsageView() ?? 'plans')
  useEffect(() => onUsageView(() => setView(takeUsageView() ?? 'plans')), [])
  const view = offered(asked) ? asked : 'plans'
  const [days, setDays] = useState<Range>(7)
  const [report, setReport] = useState<UsageReport | null>(() => kept.get('7') ?? null)
  const [error, setError] = useState<string | null>(null)
  // The numbers could not be read: reading again is the way on. A switch or Clear is pressed again itself.
  const [unread, setUnread] = useState(false)
  const [busy, setBusy] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [again, setAgain] = useState(0)
  useEffect(() => {
    let live = true
    const range = String(days)
    // What this window has counted and not yet posted is in the answer too.
    void flushNow()
      .then(() => call<UsageReport>(`/client/x/usage/report?days=${days}`))
      .then(
        (r) => {
          kept.set(range, r)
          if (live) (setReport(r), setError(null))
        },
        (e: unknown) => {
          if (refused(e)) kept.drop(range)
          // Not the numbers of the range he came from.
          if (live) (setReport(kept.get(range) ?? null), setUnread(true), setError(couldNotRead('Couldn’t load the counts.', e)))
        },
      )
    return () => void (live = false)
  }, [days, again])
  useWhenBack(unread && error !== null, () => setAgain((n) => n + 1))
  const body = useRef<HTMLDivElement>(null)
  useRowsGlide(body)
  const on = state?.on ?? report?.on ?? false
  const toggle = (next: boolean) => {
    setBusy(true)
    setCounting(next)
      // Read again: the line above says since when it counts.
      .then(() => (setError(null), setAgain((n) => n + 1)), (e: unknown) => (setUnread(false), setError(failureText(e))))
      .finally(() => setBusy(false))
  }
  const clear = (close: () => void) => {
    setBusy(true)
    call('/client/x/usage/counts', { method: 'DELETE' })
      .then(() => (setError(null), setAgain((n) => n + 1), close()), (e: unknown) => (setUnread(false), setError(failureText(e)), close()))
      .finally(() => setBusy(false))
  }
  return (
    <section className="chat overview usage"><PushesHere>
      <header className="chat-header">
        <ChannelsButton onMenu={onMenu} />
        <div className="chat-titles">
          <span className="chat-title">
            <Icon name="poll" size={20} className="title-icon" />
            Usage
          </span>
          <span className="chat-sub">{view === 'plans' ? "Your agents' plans and keys" : view === 'timeline' || view === 'speed' ? 'What your devices recorded, for you alone' : 'How you use Vocorum'}</span>
        </div>
      </header>
      <div ref={body} className="messages">
        <div className={`ov us${view === 'activity' ? '' : ` ${view}`}`}>
          <div className="us-views segmented" role="tablist" aria-label="Usage">
            {VIEWS.filter(([id]) => offered(id)).map(([id, label]) => (
              <button key={id} role="tab" aria-selected={view === id} className="segment" onClick={() => setView(id)}>
                {label}
              </button>
            ))}
          </div>
          {view === 'plans' ? (
            <Plans onOpen={onOpen} />
          ) : view === 'timeline' ? (
            <Timeline />
          ) : view === 'speed' ? (
            <Speed />
          ) : (
            <>
              <div className="us-range panel-tabs" role="group" aria-label="Range">
                {RANGES.map((r) => (
                  <button key={r} className={`tab${days === r ? ' on' : ''}`} aria-pressed={days === r} onClick={() => setDays(r)}>
                    {r} days
                  </button>
                ))}
              </div>
              {error && unread ? <NotLoaded line={Boolean(report)} retry={() => setAgain((n) => n + 1)} meanwhile={report ? null : <Outlines of="counted" label="Loading the counts" />}>{error}</NotLoaded> : <FormError>{error}</FormError>}
              {!report && !error && <Outlines of="counted" label="Loading the counts" />}
              {report && report.total.rows === 0 && (
                <p className="ov-empty" role="status">
                  {[report.on ? null : 'Counting is off.', report.since && (report.on ? startedText(report.since) : startedText(report.since).replace('Counting started', 'It last started')), report.on && 'Nothing has been counted yet.'].filter(Boolean).join(' ')}
                </p>
              )}
              {report && report.total.rows > 0 && <Tables report={report} />}
              {report && report.total.rows > 0 && report.since && <p className="us-note us-since">{startedText(report.since)}</p>}
              <div className="ov-section us-controls">
                <h3>Counting</h3>
                <div className="settings-item">
                  <div className="settings-item-text">
                    <div className="settings-label">Count what I use</div>
                    <div className="settings-item-note">Kept on your hub only, without your words.</div>
                  </div>
                  <div className="settings-item-control">
                    <Switch label="Count what I use" checked={on} disabled={!state} saving={busy} onChange={toggle} />
                  </div>
                </div>
                <div className="settings-item">
                  <div className="settings-item-text">
                    <div className="settings-label">Clear usage data</div>
                  </div>
                  <div className="settings-item-control">
                    <button className="button soft-danger" aria-label="Clear usage data" disabled={busy || !report || report.total.rows === 0} onClick={() => setClearing(true)}>
                      Clear
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
      {clearing && (
        <Dialog
          title="Clear usage data?"
          onClose={() => setClearing(false)}
          onSubmit={clear}
          footer={(close) => (
            <>
              <button type="button" className="button" onClick={close}>
                Cancel
              </button>
              <button type="submit" className="button danger" disabled={busy}>
                <Waits on={busy} failed={null}>Clear usage data</Waits>
              </button>
            </>
          )}
        >
          <p className="us-confirm">This cannot be undone.</p>
        </Dialog>
      )}
    </PushesHere></section>
  )
}
