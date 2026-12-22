// The Dashboard (was the Overview page): one command centre for the owner's machines and agents.
// One sentence of where things stand; each machine with what it is doing and, while the page is
// open, its CPU, memory and disk; the sessions (OverviewBody) on the page's own ground; the owner's accounts and keys on the right; and each machine's Kimaki log, read only.

import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { SessionSummary } from './api.ts'
import { EmbeddedPanels, Empty, Panel, PanelTabs, ScheduledPanel, type Jump } from './Panels.tsx'
import { useKeepTab } from './tab-memory.ts'
import { extensions } from './extensions.tsx'
import { Icon } from './icons.tsx'
import { OverviewBody, useNeedsYou, useWaiting } from './Overview.tsx'
import { liveRows } from './live-rows.ts'
import { TerminalPanel } from './Terminal.tsx'
import { Replicas } from './Replicas.tsx'
import { Avatar, machinePicture } from './Avatar.tsx'
import { authorColor, machineBotId } from './scope.ts'
import { sessionCounts, useMachineName, useStore } from './store.ts'
import { activeOn, activeText, byUse, hasRoom, kindLine, makerTitle, named, share, shortName, slots, stateOf, stateText, moment, tightest, title, usable, usedLeft, resets, type PlanAccount, type Slot } from './plans.ts'
import { ProviderMark } from './providers.tsx'
import { CountBadge } from './CountBadge.tsx'
import { accountMenu, accountScope, activate as makeActive, PAID_KEY, pickerScope, useAccountActions } from './account-actions.ts'
import { below, Sheet, usePress, type SheetAt } from './Sheet.tsx'
import { clockSeconds } from './text.ts'
import { selectLog, useLogAccess, useMachineLog, type LogLine, type MachineLog } from './machine-log.ts'
import { MACHINE_LIVE_FEATURE, useMachineLive, useMachinesAsked, usePlans, type Machine } from './dashboard-reports.ts'
export { MACHINE_LOG_FEATURE, type LogLine } from './machine-log.ts'
export { MACHINE_LIVE_FEATURE, type MachineLive } from './dashboard-reports.ts'

// Hubs that send each machine's numbers and Kimaki log (docs/terminal.md) list these in
// /client/state features. Until then those parts are not drawn at all.
export const TERMINAL_FEATURE = 'terminal'
const useFeature = (name: string) => useStore((d) => d.state?.features?.includes(name) === true)

// ---- small parts ----
const gb = (bytes: number) => (bytes >= 1e12 ? `${+(bytes / 1e12).toFixed(1)} TB` : `${Math.round(bytes / 1e9)} GB`)
const pct = (used: number, total: number) => (total ? Math.round((used / total) * 100) : 0)
const tone = (p: number) => (p >= 90 ? 'bad' : p >= 75 ? 'warn' : 'ok')

function Spark({ values }: { values: number[] }) {
  const w = 72
  const h = 20
  // Its room is there from the first number on; a line needs two.
  const pts = values.length < 2 ? '' : values.map((v, i) => `${(i / (values.length - 1)) * w},${h - (Math.min(100, v) / 100) * h}`).join(' ')
  return (
    <svg className="db-spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      {pts && <><polyline points={`0,${h} ${pts} ${w},${h}`} className="db-spark-fill" />
      <polyline points={pts} className="db-spark-line" /></>}
    </svg>
  )
}

// `value` null: not known yet. The row stands as it will, so nothing moves when the number comes.
function Meter({ label, value, detail, children }: { label: string; value: number | null; detail: string; children?: React.ReactNode }) {
  if (value === null) return (
    <div className="db-meter" aria-hidden="true">
      <span className="db-meter-label">{label}</span>
      <span className="db-meter-value num">–</span>
      {children ?? <span className="db-meter-track" />}
      <span className="db-meter-detail num">{'\u00a0'}</span>
    </div>
  )
  return (
    <div className={`db-meter ${tone(value)}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-valuetext={`${value}%, ${detail}`}>
      <span className="db-meter-label">{label}</span>
      <span className="db-meter-value num">{value}%</span>
      {children ?? (
        <span className="db-meter-track">
          <i style={{ width: `${value}%` }} />
        </span>
      )}
      <span className="db-meter-detail num">{detail}</span>
    </div>
  )
}

// ---- machines ----
function Machines({ live, log, onLog, terminal, onTerminal }: { live: Record<string, Machine>; log: string | null; onLog: (name: string) => void; terminal: string | null; onTerminal: (name: string | null) => void }) {
  const machines = useStore((d) => d.machines)
  const liveOn = useFeature(MACHINE_LIVE_FEATURE)
  const logOn = useLogAccess()
  const terminalOn = useFeature(TERMINAL_FEATURE)
  const state = useStore((d) => d.state)
  const machineName = useMachineName()
  const { dismissed } = useNeedsYou()
  const asking = useMachinesAsked()
  if (!machines.length) return null
  return (
    <section className="db-panel" aria-label="Machines">
      <div className="db-machines">
        {machines.map((m) => {
          const s = live[m.name]
          const name = machineName(m.name)
          const bot = state && machineBotId(state, m.name)
          const picture = machinePicture(state, m.name)
          const off = m.online === false
          // The hub counts every wait and failure on the machine; what he dismissed is his own.
          const left = (state: 'waiting' | 'failed') => Math.max(0, m[state] - dismissed.filter((d) => d.state === state && d.machine?.toLowerCase() === m.name.toLowerCase()).length)
          const waiting = left('waiting'), failed = left('failed')
          const cls = off ? 'idle' : failed ? 'bad' : waiting ? 'warn' : 'ok'
          const words = off ? ['Offline'] : [m.running && `${m.running} running`, waiting && `${waiting} waiting`].filter((w) => w !== 0)
          if (!words.length) words.push('Idle')
          const cpu = s ? Math.round(s.load.at(-1) ?? 0) : null
          return (
            <div key={m.name} className={`db-machine ${cls}`} aria-selected={log === m.name}>
              <div className="db-machine-head">
                <span className="db-machine-icon" aria-hidden="true">
                  {bot || picture ? (
                    <Avatar id={bot ?? `machine:${m.name}`} name={name} size="panel" src={picture} />
                  ) : (
                    <span className="avatar panel">{name.slice(0, 1).toUpperCase()}</span>
                  )}
                </span>
                <span className="db-machine-words">
                  <b className="db-machine-name" style={{ color: state ? authorColor(state, undefined, '', m.name) : undefined }}>
                    {name}
                  </b>
                  <span className="db-machine-state">
                    {words.map((w, i) => <Fragment key={i}>{i > 0 && ' · '}<span>{w}</span></Fragment>)}
                    {failed > 0 && !off && <> · <span className="db-failed">{failed} failed</span></>}
                  </span>
                </span>
              </div>
              {s && !off ? (
                <div className="db-meters">
                  <Meter label="CPU" value={cpu!} detail={`${s.cpu.length} ${s.cpu.length === 1 ? 'core' : 'cores'}`}>
                    <Spark values={s.load} />
                  </Meter>
                  <Meter label="Memory" value={pct(s.mem.used, s.mem.total)} detail={`${gb(s.mem.used)} of ${gb(s.mem.total)}`} />
                  <Meter label="Disk" value={pct(s.disk.used, s.disk.total)} detail={`${gb(s.disk.total - s.disk.used)} free`} />
                </div>
              ) : off && liveOn ? (
                <p className="db-quiet">No numbers while it is offline.</p>
              ) : asking ? (
                <div className="db-meters">
                  <Meter label="CPU" value={null} detail=""><Spark values={[]} /></Meter>
                  <Meter label="Memory" value={null} detail="" />
                  <Meter label="Disk" value={null} detail="" />
                </div>
              ) : null}
              {(logOn || terminalOn) && (
                <div className="db-machine-acts">
                  {logOn && (
                    <button className="button db-small" onClick={() => onLog(m.name)} aria-pressed={log === m.name}>
                      <Icon name="feed" size={16} /> Log
                    </button>
                  )}
                  {terminalOn && (
                    <button className="button db-small" onClick={() => onTerminal(terminal === m.name ? null : m.name)} aria-pressed={terminal === m.name}>
                      <Icon name="code" size={16} /> Terminal
                    </button>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}

// ---- accounts ----
type Spend = { spend?: { today?: number; month?: number; unit?: string }; spend_limit?: { month: number; unit?: string } }
const money = (n: number, unit = 'USD') => (unit === 'USD' ? `$${n.toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: n < 100 ? 2 : 0 })}` : `${n} ${unit}`)

const actionNeeded = (a: PlanAccount) => a.status === 'credit' || (a.status === 'login' && (a.active || a.threads.length > 0))
// Its tone: red where something must be done, amber while limited or near a limit.
const toneOf = (a: PlanAccount) => (actionNeeded(a) ? 'stopped' : a.status === 'limited' || stateOf(a) === 'close' ? 'close' : 'ok')

/** Its state in a word or two, where it is not simply fine: "Out of credit", "Back Mon 23:45". */
function stateWords(a: PlanAccount, now: number) {
  const model = a.limited_by?.model?.replace(/^claude-/i, '').replace(/-(\d+)-(\d+)$/, ' $1.$2').replaceAll('-', ' ').replace(/^./, c => c.toUpperCase())
  return a.status === 'ok' ? (stateOf(a) === 'close' ? 'Near limit' : '')
    : a.status === 'credit' ? 'Out of credit' : a.status === 'login' ? (actionNeeded(a) ? 'Sign in again' : 'Signed out')
    : a.status === 'unreachable' ? 'Not reachable'
    : `${model ? `${model} ` : ''}${a.until && a.until > now ? `${model ? 'back' : 'Back'} ${moment(a.until, now)}` : model ? 'limited' : 'Limited'}`
}

/** One line for a choice: what it is, its state, and its room or spend. */
function brief(a: PlanAccount & Spend, now: number) {
  const t = tightest(a)
  const room = a.kind === 'key' ? (a.spend?.month !== undefined ? `${money(a.spend.month)} this month` : '') : t && t.last_read !== undefined ? `${t.label}: ${resets(t, now)!.words}` : t && Number.isFinite(t.used) ? `${t.label} ${Math.round(share(t))}%` : ''
  return [a.kind === 'key' ? [PAID_KEY, a.hint].filter(Boolean).join(' · ') : kindLine(a), stateWords(a, now), room].filter(Boolean).join(' · ')
}

function AccountRow({ a, all, now }: { a: PlanAccount & Spend; all: PlanAccount[]; now: number }) {
  const name = named(a, all)
  // A right click or More, a hold or More on touch.
  const { acts, begin, menu, close, said } = useAccountActions<string>(all)
  const open = (at: SheetAt) => {
    const controls = begin(accountScope(a.id), text => text)
    if (controls) controls.ask(accountMenu({ ...a, name }, at, controls))
  }
  const press = usePress(open)
  const st = toneOf(a)
  const status = stateWords(a, now)
  const where = activeText(a)
  return (
    <li className={`db-acct ${st}`} {...(acts ? press : {})}>
      <div className="db-acct-head">
        <span className="db-acct-mark" aria-hidden="true">
          <Icon name={a.kind === 'plan' ? 'user' : 'key'} size={14} />
        </span>
        <span className="db-acct-name" title={name}>
          {name}
        </span>
        {status && <span className={`db-acct-state ${st}`} title={stateText(a, now)}>{status}</span>}
        {acts && (
          <button className="icon-button db-acct-more" aria-label={`More for ${name}`} title="More" onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            open({ rect: r, align: 'end', measure: () => r })
          }}>
            <Icon name="more" size={16} />
          </button>
        )}
      </div>
      <div className="db-acct-kind">{kindLine(a)}</div>
      <div className={`db-acct-where${where.startsWith('Active') ? ' on' : ''}`}>{where}</div>
      {said && <div className="db-acct-said" role="status">{said}</div>}
      {a.kind === 'key' ? (
        a.spend?.month !== undefined ? (
          <div className={`db-limit ${a.spend_limit ? tone(pct(a.spend.month, a.spend_limit.month)) : 'ok'}`}>
            <span className="db-limit-label">This month</span>
            {a.spend_limit && <span className="db-limit-track"><i style={{ width: `${pct(a.spend.month, a.spend_limit.month)}%` }} /></span>}
            <span className="db-limit-num num">
              <b>{money(a.spend.month)}</b>
              {a.spend_limit ? ` of ${money(a.spend_limit.month)}` : ''}
            </span>
            {a.spend.today !== undefined && <span className="db-limit-when num">{money(a.spend.today)} today</span>}
          </div>
        ) : null
      ) : (
        a.limits.map((l) => {
          if (!Number.isFinite(l.used)) return <div key={l.id} className="db-limit"><span className="db-limit-label">{l.label}</span><span className="db-limit-when">Unavailable</span></div>
          const t = usedLeft(l)
          const r = resets(l, now)
          return (
            <div key={l.id} className={`db-limit ${share(l) >= 100 ? 'bad' : share(l) >= 80 ? 'warn' : 'ok'}`}>
              <span className="db-limit-label">{l.label}</span>
              <span className="db-limit-track">
                <i style={{ width: `${share(l)}%` }} />
              </span>
              {l.last_read === undefined && <span className="db-limit-num num" title={`${t.used} · ${t.left}`}><b>{t.used.replace(/ used$/, '')}</b></span>}
              {r && <span className={`db-limit-when${l.last_read === undefined ? '' : ' alone'}`} title={r.at || undefined}>{r.words.replace('resets in', 'in').replace('not used yet', 'Unused')}</span>}
            </div>
          )
        })
      )}
      {menu && <Sheet spec={menu} onClose={close} />}
    </li>
  )
}

// What each machine's agents run on now, as the control to change it (Xipz 16 and 19 Dec): each machine,
// per provider, the one login or key in use by its maker's mark and a short name. A tap lists what else that
// machine has for the provider, the one in use ticked, each with its room; a pick makes it the one there.
// When the one in use cannot be used now and another saved there can, that is offered under the machine.
function ActiveLines({ accounts, now }: { accounts: (PlanAccount & Spend)[]; now: number }) {
  const { acts, begin, menu, close, said } = useAccountActions<{ machine: string; text: string }>(accounts)
  const lines = slots(accounts)
  // A key asks first (account-actions.ts activate); a login is made active at once.
  const activate = (a: PlanAccount, machine: string, at?: SheetAt) => {
    const controls = begin(accountScope(a.id), text => ({ machine, text }))
    if (controls) makeActive({ ...a, name: title(a) }, [machine], at, controls)
  }
  const pick = (machine: string, s: Slot, el: HTMLElement) => begin(pickerScope(machine, s.maker), text => ({ machine, text }))?.ask({
    at: below(el, 'start'),
    title: `${makerTitle(s.maker)} on ${machine}`,
    subtitle: `What ${machine}\u2019s agents use`,
    groups: [s.choices.map((c) => ({
      label: title(c),
      radio: true,
      checked: s.using.includes(c),
      art: <ProviderMark model={{ id: c.provider.toLowerCase(), provider: c.provider.toLowerCase() }} size={18} />,
      sub: brief(c, now),
      disabled: c.status === 'login',
      run: () => { if (!s.using.includes(c)) activate(c, machine, below(el, 'start')) },
    }))],
  })
  return (
    <>
      <ul className="db-using" aria-label="Active on each machine">
        {lines.map(({ machine, slots }) => {
          const offers = acts ? slots.filter((s) => s.switchTo) : []
          return (
            <Fragment key={machine}>
              <li className="db-using-row" aria-label={`${machine}: ${slots.map((s) => (s.active ? title(s.active) : `none for ${makerTitle(s.maker)}`)).join(', ')}`}>
                <span className="db-using-machine"><Icon name="monitor" size={12} /><span className="db-using-machine-name">{machine}</span></span>
                {slots.map((s) => {
                  const a = s.active
                  const inner = (
                    <>
                      {a ? <ProviderMark model={{ id: a.provider.toLowerCase(), provider: a.provider.toLowerCase() }} size={12} /> : <ProviderMark model={{ id: s.maker, provider: s.maker }} size={12} />}
                      <span className="db-using-name">{a ? shortName(a) : 'None'}</span>
                    </>
                  )
                  const tone = a ? (usable(a) ? toneOf(a) : 'stopped') : 'none'
                  const label = `${makerTitle(s.maker)} on ${machine}: ${a ? title(a) : 'none in use'}`
                  return acts ? (
                    <button key={s.maker} className={`db-using-acct ${tone}`} aria-label={label} aria-haspopup="menu" title={a ? `${title(a)} · ${brief(a, now)}` : undefined} onClick={(e) => pick(machine, s, e.currentTarget)}>
                      {inner}
                      <Icon name="down" size={12} className="db-using-open" />
                    </button>
                  ) : (
                    <span key={s.maker} className={`db-using-acct ${tone}`} aria-label={label} title={a ? `${title(a)} · ${kindLine(a)}` : undefined}>{inner}</span>
                  )
                })}
              </li>
              {(offers.length > 0 || said?.machine === machine) && (
                <li className="db-using-more">
                  {offers.map((s) => (
                    <button key={s.maker} className="button primary db-small db-switch" onClick={() => activate(s.switchTo!, machine)}>
                      Switch {machine} to {title(s.switchTo!)}
                    </button>
                  ))}
                  {said?.machine === machine && <span className="db-using-said" role="status">{said.text}</span>}
                </li>
              )}
            </Fragment>
          )
        })}
      </ul>
      {menu && <Sheet spec={menu} onClose={close} />}
    </>
  )
}

// Activity is available to the owner even before any machine has reported limits.
function UsageLink({ onOpen }: { onOpen: Open }) {
  const owner = useStore(d => d.state?.hub_owner === true)
  if (!owner || !extensions.some(e => e.id === 'usage' && e.Page)) return null
  return (
    <button className="link-button" onClick={() => onOpen('x:usage')}>
      Usage page <Icon name="chevron" size={14} />
    </button>
  )
}

function Accounts({ accounts, now, onOpen }: { accounts: PlanAccount[] | null; now: number; onOpen: Open }) {
  const [all, setAll] = useState(false)
  const section = useRef<HTMLElement>(null)
  const [capacity, setCapacity] = useState(6)
  useEffect(() => {
    const el = section.current
    const work = el?.closest('.db-columns')?.querySelector('.db-main > .ov')
    if (!work || !el) return
    const observer = new ResizeObserver(() => {
      const beside = el.getBoundingClientRect().left > work.getBoundingClientRect().left
      setCapacity(beside ? Math.max(6, Math.round((work.clientHeight - 64) / 94)) : 6)
    })
    observer.observe(work)
    return () => observer.disconnect()
  }, [!!accounts?.length])
  if (!accounts?.length) return null
  // What can be used first; what cannot after it, though never hidden while it needs something done.
  const ordered = byUse(accounts)
  const shown = all ? ordered : ordered.filter((a, i) => i < capacity || actionNeeded(a))
  const room = accounts.filter(hasRoom).length
  return (
    <section ref={section} className="db-side-block" aria-label="Accounts">
      <h3 className="db-h">
        <Icon name="key" size={16} />
        Accounts <span className="num">{room} of {accounts.length} with room</span>
      </h3>
      {accounts.some(a => activeOn(a).length) && <ActiveLines accounts={accounts} now={now} />}
      <ul className="db-accts">
        {shown.map((a) => (
          <AccountRow key={a.id} a={a} all={accounts} now={now} />
        ))}
      </ul>
      <div className="db-side-foot">
        {(all || shown.length < ordered.length) && (
          <button className="link-button" onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : `Show all ${ordered.length}`}
          </button>
        )}
        <UsageLink onOpen={onOpen} />
      </div>
    </section>
  )
}

// ---- log ----
export function foldLog(lines: LogLine[]) {
  const rows: (LogLine & { count: number })[] = []
  for (const line of lines) {
    const last = rows.at(-1)
    if (last && last.level === line.level && last.text === line.text) last.count++
    else rows.push({ ...line, count: 1 })
  }
  return rows
}

function Log({ machine, lines, quiet }: MachineLog) {
  const [expanded, setExpanded] = useState(false)
  const machines = useStore((d) => d.machines)
  const machineName = useMachineName()
  return (
    <section className="db-side-block db-log" data-expanded={expanded} aria-label="Kimaki log">
      <h3 className="db-h">
        <Icon name="feed" size={16} />
        Kimaki log
        <span className="db-live">{!quiet && lines && <><i /> live</>}</span>
        <button className="link-button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? 'Collapse log' : 'Expand log'}</button>
      </h3>
      <div className="db-tabs" role="tablist">
        {machines.map((m) => (
          <button key={m.name} role="tab" aria-selected={machine === m.name} className="db-tab" onClick={() => selectLog(m.name)}>
            <i className={`dot${m.online === false ? ' off' : ''}`} />
            {machineName(m.name)}
          </button>
        ))}
      </div>
      <div className="db-log-body" role="log" aria-live="off">
        {quiet ? <div className="db-quiet">{quiet}</div> : lines === null && <div className="db-quiet">Reading…</div>}
        {lines && foldLog(lines).map((l, i) => (
          <div key={i} className={`db-log-line ${l.level}`}>
            <span className="num">{clockSeconds(l.at)}</span>
            <span>{l.count > 1 && <b className="db-repeat">×{l.count}</b>}{l.text}</span>
          </div>
        ))}
      </div>
      <p className="db-quiet">Read only. Secrets in a line show masked.</p>
    </section>
  )
}

// Only the visible tab watches a machine, log or account feed.
type AgentTab = Exclude<SessionSummary['state'], 'idle'> | 'scheduled'
/** One wait: an agent's thread and when that wait began. The same thread waiting again later is a new wait. */
export const waitKey = (s: SessionSummary) => `${s.id}\n${s.since}`
export const AGENT_TABS: readonly AgentTab[] = ['busy', 'waiting', 'failed', 'done', 'scheduled']
// `chosen: false`: the tab was picked for him (Waiting while something waits), so it is not his last tab.
// This filters the viewer's schedules, including those in a chat they lost.
// App uses `channelId` for panels that follow or close with the current chat.
export type DashboardView = { kind: 'agents'; tab?: AgentTab; scheduledChannelId?: string; chosen?: false } | { kind: 'machines'; tab?: MachineTab }
export type DashboardKind = DashboardView['kind']

// The alert on Machines and the two counts in Services always describe the same fleet,
// even when the list below is narrowed to the open thread or agent.
export function useServiceCounts() {
  const services = useStore(d => d.services)
  const failed = services?.filter(s => s.status === 'failed' || s.status === 'restarting').length ?? 0
  const healthy = services?.filter(s => s.status === 'running' || s.status === 'waiting').length ?? 0
  const label = [failed && `${failed} failed`, healthy && `${healthy} healthy`].filter(Boolean).join(', ')
  return { failed, healthy, label }
}

type MachineTab = 'stats' | 'logs' | 'services' | 'copies' | 'usage'
export const MACHINE_TABS: readonly MachineTab[] = ['stats', 'logs', 'services', 'copies', 'usage']
type Open = (id: string) => void

function Stats({ onLog }: { onLog: Open }) {
  const machines = useStore(d => d.machines)
  const live = useMachineLive()
  const [terminal, setTerminal] = useState<string | null>(null)
  if (!machines.length) return <Empty icon="monitor" title="No machines connected" />
  const online = machines.filter(m => m.online !== false).length
  return <>
    <h3 className="db-h">{online} of {machines.length} online</h3>
    <Machines live={live} log={null} onLog={onLog} terminal={terminal} onTerminal={setTerminal} />
    {terminal && <TerminalPanel key={terminal} machine={terminal} onClose={() => setTerminal(null)} />}
  </>
}

function Usage({ onOpen }: { onOpen: Open }) {
  const accounts = usePlans()
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])
  if (!accounts?.length) return <Empty icon="key" title="No account usage reported"><UsageLink onOpen={onOpen} /></Empty>
  return <Accounts accounts={accounts} now={now} onOpen={onOpen} />
}

function MachineTabs({ tab = 'stats', setTab, onOpen, services }: { tab?: MachineTab; setTab: (tab: MachineTab) => void; onOpen: Open; services: ReactNode }) {
  const counts = useServiceCounts()
  const log = useMachineLog(tab === 'logs')
  const copies = useStore(d => Object.keys(d.replicas ?? {}).length)
  // Pressed again, Services goes back to its list from one that is open.
  const [again, setAgain] = useState(0)
  return <>
    <div className="panel-meta dashboard-tabs"><PanelTabs instant label="Machines" value={tab} onChange={next => { if (next === tab) setAgain(n => n + 1); setTab(next) }} tabs={[
      { id: 'stats', label: 'Stats' }, { id: 'logs', label: 'Logs' }, { id: 'services', label: 'Services' }, { id: 'copies', label: 'Copies' }, { id: 'usage', label: 'Usage' },
    ]} /></div>
    {tab === 'services' ? <>
      {counts.label && <div className="service-counts" aria-label={`Services: ${counts.label}`}>
        {counts.failed > 0 && <span><CountBadge count={counts.failed} /> Needs attention</span>}
        {counts.healthy > 0 && <span><CountBadge count={counts.healthy} quiet /> Healthy</span>}
      </div>}
      <EmbeddedPanels key={again} value>{services}</EmbeddedPanels>
    </> : (
      <div key={tab} className="panel-body db">
        {tab === 'stats' && <Stats onLog={name => { selectLog(name); setTab('logs') }} />}
        {tab === 'logs' && (log ? <Log {...log} /> : <Empty icon="feed" title="No machine logs available" />)}
        {tab === 'copies' && (copies ? <Replicas details /> : <Empty icon="server" title="No hub copies reported" />)}
        {tab === 'usage' && <Usage onOpen={onOpen} />}
      </div>
    )}
  </>
}

type DashboardActions = { onClose: () => void; onOpen: Open; onJump: Jump; show: (view: DashboardView) => void }
function AgentTabs({ view, onOpen, onJump, onClose, show }: DashboardActions & { view: Extract<DashboardView, { kind: 'agents' }> }) {
  const { tab = 'busy', scheduledChannelId: channelId } = view
  const waiting = useWaiting().length
  return <>
    <div className="panel-meta dashboard-tabs"><PanelTabs<AgentTab> instant label="Agents" value={tab} onChange={next => show({ kind: 'agents', tab: next })} tabs={[
      { id: 'busy', label: 'Running' }, { id: 'waiting', label: <>Waiting <CountBadge count={waiting} /></> }, { id: 'failed', label: 'Failed' }, { id: 'done', label: 'Done' },
      { id: 'scheduled', label: 'Scheduled' },
    ]} /></div>
    {tab === 'scheduled' ? <EmbeddedPanels value>
      <ScheduledPanel key={channelId ?? 'all'} opening={view} channelId={channelId} onOpen={onOpen} onJump={onJump} onClose={onClose} />
    </EmbeddedPanels> : <div key={tab} className="panel-body" {...liveRows}><OverviewBody only={tab} onOpen={onOpen} /></div>}
  </>
}

export function DashboardPanel({ view, services, ...actions }: DashboardActions & { view: DashboardView; services: ReactNode }) {
  const viewer = useStore(d => d.viewerVersion ?? 0)
  const agents = view.kind === 'agents'
  const waits = useWaiting()
  // Agents notes which waits it showed him, so only a wait begun since then takes the drawer to Waiting.
  useKeepTab(view.kind, view.tab ?? (agents ? 'busy' : 'stats'), !(agents && view.chosen === false), agents ? waits.map(waitKey) : undefined)
  return (
    <Panel key={viewer} title={agents ? 'Agents' : 'Machines'} icon={agents ? 'robot' : 'bolt'} kind={view.kind} anchor={`.${view.kind}-button, .user-panel-more`} onClose={actions.onClose}>
      {view.kind === 'agents' ? <AgentTabs {...actions} view={view} />
        : <MachineTabs tab={view.tab} setTab={tab => actions.show({ kind: 'machines', tab })} onOpen={actions.onOpen} services={services} />}
    </Panel>
  )
}

// ---- page ----
export function DashboardBody({ onOpen }: { onOpen: (id: string) => void }) {
  const viewer = useStore(d => d.viewerVersion ?? 0)
  return <ViewerDashboard key={viewer} onOpen={onOpen} />
}

function ViewerDashboard({ onOpen }: { onOpen: (id: string) => void }) {
  const machines = useStore((d) => d.machines)
  const sessions = useStore((d) => d.sessions)
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(id)
  }, [])
  const live = useMachineLive()
  const accounts = usePlans()
  const log = useMachineLog()
  const [terminal, setTerminal] = useState<string | null>(null)
  const needs = useNeedsYou()
  const counts = { waiting: needs.waiting.length, failed: needs.failed.length, busy: sessionCounts(sessions).busy }
  const online = machines.filter((m) => m.online !== false).length
  const asks = counts.waiting ? `${counts.waiting} ${counts.waiting === 1 ? 'thing needs' : 'things need'} you` : 'Nothing needs you'
  const sentence = counts.failed ? `${asks}, ${counts.failed} ${counts.failed === 1 ? 'run' : 'runs'} failed.` : `${asks}.`
  const agents = counts.busy ? `${counts.busy} ${counts.busy === 1 ? 'agent' : 'agents'} running` : 'No agents running'
  const total = machines.length
  const fleet = !total ? 'No machines connected' : total === 1 ? (online ? '1 machine online' : 'Your machine is offline') : online === total ? `${total === 2 ? 'Both' : `All ${total}`} machines online` : `${online} of ${total} machines online`
  const sub = `${agents}. ${fleet}.`
  return (
    <div className="db">
      <header className="db-hero">
        <h2 className="db-sentence">
          {sentence} <span className="db-sentence-sub">{sub}</span>
        </h2>
        <div className="db-tiles">
          <Tile tone={counts.waiting ? 'accent' : 'idle'} value={counts.waiting} label="need you" />
          <Tile tone={counts.failed ? 'bad' : 'idle'} value={counts.failed} label="failed" />
          <Tile tone="busy" value={counts.busy} label="running" />
          {accounts && accounts.length > 0 && <Tile tone={accounts.some((a) => stateOf(a) === 'stopped' && a.active) ? 'warn' : 'ok'} value={accounts.filter(hasRoom).length} label={`of ${accounts.length} accounts with room`} />}
        </div>
      </header>
      <Machines live={live} log={log?.machine ?? null} onLog={selectLog} terminal={terminal} onTerminal={setTerminal} />
      <Replicas />
      {terminal && <TerminalPanel key={terminal} machine={terminal} onClose={() => setTerminal(null)} />}
      <div className="db-columns">
        <div className="db-main" {...liveRows}>
          <OverviewBody onOpen={onOpen} />
        </div>
        <aside className="db-side">
          <Accounts accounts={accounts} now={now} onOpen={onOpen} />
        </aside>
      </div>
      {log && <Log {...log} />}
    </div>
  )
}

function Tile({ value, label, tone }: { value: number; label: string; tone: string }) {
  return (
    <div className={`db-tile ${tone}`}>
      <b className="num">{value}</b>
      <span>{label}</span>
    </div>
  )
}
