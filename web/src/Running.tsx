// The Dashboard's running threads. A selection belongs to this list, never the sidebar.
import { Fragment, memo, useEffect, useRef, useState } from 'react'
import type { SessionSummary } from './api.ts'
import { Dialog } from './Dialog.tsx'
import { extensions } from './extensions.tsx'
import { Icon } from './icons.tsx'
import { modelName, ProviderMark } from './providers.tsx'
import { choices, endRun, levelName, runKey, supports, type Apply, type RunAction } from './run-actions.tsx'
import { elapsedRun } from './run-clock.ts'
import { below, Sheet, usePress, type SheetAction, type SheetSpec } from './Sheet.tsx'
import { useStable } from './stable.ts'
import { store, useMachineName, useStore } from './store.ts'

type Props = {
  items: SessionSummary[]; names: (s: string) => string; onOpen: (id: string) => void; onDismiss: (s: SessionSummary) => void
  age: (iso: number, now: number) => string; now: number; known: Set<string> | null
}
type Act = (kind: RunAction, runs: SessionSummary[], anchor: Element) => void
const message = (e: unknown) => e instanceof Error ? e.message : String(e)
const info = (label: string): SheetAction => ({ label, disabled: true, run() {} })

function EndButtons({ runs, act, busy, icons = false }: { runs: SessionSummary[]; act: Act; busy: boolean; icons?: boolean }) {
  const canStop = useStore(() => runs.every(s => supports(s, 'abort')))
  const canKill = useStore(() => runs.every(s => supports(s, 'kill')))
  const why = 'Kill needs a bot update on this machine.'
  return <>
    <button className={icons ? 'icon-button' : undefined} aria-label="Stop" title={canStop ? 'Stop the current run' : 'Stop is unavailable on this bot'} disabled={busy || !canStop} onClick={e => act('Stop', runs, e.currentTarget)}>{icons ? <Icon name="stop" size={18} /> : 'Stop'}</button>
    <button className={icons ? 'icon-button run-kill' : 'run-kill'} aria-label="Kill" title={canKill ? 'Kill this session' : why} disabled={busy || !canKill} onClick={e => act('Kill', runs, e.currentTarget)}>{icons ? <Icon name="signout" size={18} /> : 'Kill'}</button>
    {!icons && !canKill && <small>{why}</small>}
  </>
}

const Run = memo(function Run({ s, names, onOpen, onDismiss, age, now, selected, selecting, busy, arriving, toggle, act }: Omit<Props, 'known' | 'items'> & {
  s: SessionSummary; selected: boolean; selecting: boolean; busy: boolean; arriving: boolean; toggle: (runs: SessionSummary[]) => void; act: Act
}) {
  const [fade] = useState(arriving)
  const press = usePress(() => toggle([s]))
  const elapsed = elapsedRun(s)
  const title = names(s.title)
  const model = s.model
  return (
    <div className={`ov-item run-row${fade ? ' arriving' : ''}`} data-selected={selected}>
      <button className="run-pick" role="checkbox" aria-label={`Select ${title}`} aria-checked={selected} onClick={() => toggle([s])}>
        <i className="st busy" /><span className="run-box">{selected && <Icon name="tick" size={14} />}</span>
      </button>
      <button className="ov-main" {...press} onClick={() => selecting ? toggle([s]) : onOpen(s.id)}>
        <span className="ov-title">{title}</span>
        <span className="ov-line">{s.lastStep ? names(s.lastStep) : 'Working'}</span>
      </button>
      <div className="run-model">
        <button aria-label={`Change model for ${title}`} title="Change model" disabled={busy} onClick={e => act('Model', [s], e.currentTarget)}>
          {model && <ProviderMark model={model} size={14} />}<span>{model ? `${model.next ? 'Next: ' : ''}${modelName(model)}` : 'Choose model'}</span>
        </button>
        {model && <><span>·</span><button aria-label={`Change reasoning for ${title}`} title="Change reasoning" disabled={busy} onClick={e => act('Reasoning', [s], e.currentTarget)}>{levelName(model.effort)}</button></>}
      </div>
      <span className="ov-age num">{elapsed !== null ? age(0, elapsed) : ''}</span>
      {!selecting && <div className="run-tools">
        <EndButtons runs={[s]} act={act} busy={busy} icons />
        <button className="icon-button" aria-label="Dismiss" title="Dismiss" onClick={() => onDismiss(s)}><Icon name="close" size={16} /></button>
      </div>}
      {extensions.map(e => e.OverviewNote && <e.OverviewNote key={e.id} session={s} />)}
    </div>
  )
})

export function Running({ items, known, ...row }: Props) {
  const machine = useMachineName()
  const [picked, setPicked] = useState(new Set<string>())
  const [mode, setMode] = useState(false)
  const [busy, setBusy] = useState(false)
  const [menu, setMenu] = useState<SheetSpec | null>(null)
  const [kill, setKill] = useState<SessionSummary[] | null>(null)
  const lock = useRef(false)
  const selected = items.filter(s => picked.has(runKey(s)))
  const selecting = mode || selected.length > 0
  const groups = new Map<string, SessionSummary[]>()
  for (const s of items) {
    const key = JSON.stringify([s.machine, s.projectId ?? s.project ?? s.id])
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(s)
  }
  const clear = () => { setMode(false); setPicked(new Set()) }
  useEffect(() => {
    if (!selecting || menu || kill) return
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) clear() }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [selecting, menu, kill])

  const apply = async (runs: SessionSummary[], kind: RunAction, execute: Apply) => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    const failures = new Map<string, string>()
    try {
      // Bound concurrent bot commands. On partial success only the failed runs stay selected.
      for (let i = 0; i < runs.length; i += 4) {
        await Promise.all(runs.slice(i, i + 4).map(async s => {
          try { await execute(s) } catch (e) { failures.set(runKey(s), `${row.names(s.title)}: ${message(e)}`) }
        }))
      }
      if (failures.size) store.notice(`${kind} failed for ${failures.size} of ${runs.length}. ${failures.values().next().value}`)
      else store.notice(kind === 'Stop' || kind === 'Kill' ? `${kind} requested.` : `${kind} set for the next step.`)
      if (selecting) {
        setMode(false)
        setPicked(prev => {
          const next = new Set(prev)
          for (const s of runs) if (!failures.has(runKey(s))) next.delete(runKey(s))
          return next
        })
      }
    } finally { lock.current = false; setBusy(false) }
  }
  const { toggle, act } = useStable({
    toggle: (runs: SessionSummary[]) => setPicked(prev => {
      const next = new Set(prev)
      const all = runs.every(s => prev.has(runKey(s)))
      for (const s of runs) all ? next.delete(runKey(s)) : next.add(runKey(s))
      return next
    }),
    act: (kind: RunAction, runs: SessionSummary[], anchor: Element) => {
      if (!runs.length || lock.current) return
      if (kind === 'Stop') return void apply(runs, kind, endRun('abort'))
      if (kind === 'Kill') return setKill(runs)
      const spec: SheetSpec = { title: kind, at: below(anchor), tablet: true, groups: [[info('Loading…')]] }
      setMenu(spec)
      const show = (list: SheetAction[]) => setMenu(open => open === spec ? { ...spec, groups: [list] } : open)
      void choices(kind, runs, execute => void apply(runs, kind, execute)).then(show, e => show([info(message(e))]))
    },
  })
  return <>
    <div className="run-head" data-selecting={selecting}>
      <h3><Icon name="bolt" size={16} className="ov-section-icon" />{selecting ? `${selected.length} selected` : <>Running · <span className="num">{items.length}</span></>}</h3>
      {selecting && <div className="run-bar">
        <button disabled={busy || !selected.length} aria-label="Change model" onClick={e => act('Model', selected, e.currentTarget)}>Model</button>
        <button disabled={busy || !selected.length} aria-label="Change reasoning" onClick={e => act('Reasoning', selected, e.currentTarget)}>Reasoning</button>
        <EndButtons runs={selected} act={act} busy={busy || !selected.length} />
      </div>}
      <button className="link-button run-select" onClick={() => selecting ? clear() : setMode(true)}>{selecting ? 'Cancel' : 'Select'}</button>
    </div>
    {[...groups].map(([key, runs]) => {
      const first = runs[0]!
      const project = first.project || 'Other'
      const count = runs.filter(s => picked.has(runKey(s))).length
      return <Fragment key={key}>
        <button className="run-group" role="checkbox" aria-label={`Select ${project} group`} aria-checked={count === runs.length ? true : count ? 'mixed' : false} onClick={() => toggle(runs)}>
          {selecting ? <span className="run-box">{count > 0 && (count === runs.length ? <Icon name="tick" size={14} /> : '−')}</span> : <Icon name="hash" size={16} />}
          <b>{project}</b><span>{runs.length}</span>{first.machine && <span>{machine(first.machine)}</span>}
        </button>
        {runs.map(s => <Run {...row} key={runKey(s)} s={s} selected={picked.has(runKey(s))} selecting={selecting} busy={busy} toggle={toggle} act={act} arriving={known !== null && !known.has(`busy:${s.id}`)} />)}
      </Fragment>
    })}
    {menu && <Sheet spec={menu} onClose={() => setMenu(null)} />}
    {kill && <Dialog title={kill.length === 1 ? 'Kill this session?' : `Kill ${kill.length} sessions?`} onClose={() => setKill(null)} footer={close => <>
      <button className="button medium" onClick={close}>Cancel</button>
      <button className="button medium danger" disabled={busy} onClick={() => { close(); void apply(kill, 'Kill', endRun('kill')) }}>Kill</button>
    </>}>
      <p>This stops running commands and cancels queued messages in the selected threads. Your conversation history stays. Your next message resumes the session.</p>
      <ul>{kill.map(s => <li key={s.id}>{row.names(s.title)}</li>)}</ul>
    </Dialog>}
  </>
}
