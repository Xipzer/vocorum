// The running threads (Agents, Running). A selection belongs to this list, never the sidebar.
import { levelName } from '../../src/thread-model.ts'
import { Fragment, memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SessionSummary } from './api.ts'
import { FormError } from './ErrorNote.tsx'
import { extensions } from './extensions.tsx'
import { failureText } from './failure.ts'
import { Icon } from './icons.tsx'
import { shownState } from './background.ts'
import { modelName, ProviderMark } from './providers.tsx'
import { choices, stopRun, runKey, supportsStop, type Apply, type RunAction } from './run-actions.tsx'
import { useRunAge } from './message-age.ts'
import { below, Sheet, usePress, type SheetAction, type SheetSpec } from './Sheet.tsx'
import { useStable } from './stable.ts'
import { StopButton } from './StopButton.tsx'
import { store, useMachineName, useStore } from './store.ts'
import { HoldRow } from './HoldRow.tsx'
import { Said } from './Unheard.tsx'
import { unheardWords } from './unheard.ts'
import { useDesktop } from './viewport.ts'
import { Waits, WaitsLink } from './WaitRing.tsx'

type Props = {
  items: SessionSummary[]; names: (s: string) => string; onOpen: (id: string) => void; onDismiss: (s: SessionSummary, undo?: boolean) => void
  age: (ms: number) => string; known: Set<string> | null
}
type Act = (kind: RunAction, runs: SessionSummary[], anchor: Element) => void
const info = (label: string): SheetAction => ({ label, disabled: true, run() {} })

function StopRuns({ runs, act, busy, on, square }: { runs: SessionSummary[]; act: Act; busy: boolean; on: boolean; square?: 'alone' }) {
  const canStop = useStore(() => runs.every(supportsStop))
  return <StopButton square={square} on={on} aria-label="Stop" title={canStop ? 'Stop the current run' : 'Stop is unavailable on this bot'} disabled={busy || !canStop} onClick={e => act('Stop', runs, e.currentTarget)} />
}

const Run = memo(function Run({ s, names, onOpen, onDismiss, age, selected, selecting, busy, doing, arriving, toggle, act }: Omit<Props, 'known' | 'items'> & {
  s: SessionSummary; selected: boolean; selecting: boolean; busy: boolean; doing: RunAction | null; arriving: boolean; toggle: (runs: SessionSummary[]) => void; act: Act
}) {
  const [fade] = useState(arriving)
  const press = usePress(() => toggle([s]))
  const shown = shownState(s), elapsed = useRunAge(shown === 'unheard' ? undefined : s, age)
  const title = names(s.title)
  const model = s.model
  const desktop = useDesktop()
  const dismiss = <button className="icon-button" aria-label="Dismiss" title="Hide this row without stopping the run" onClick={() => onDismiss(s, true)}>
    <Icon name="close" />
  </button>
  // On touch the clock stands straight after the title; a desktop keeps it at the row's end, where its tools come.
  const clock = <span className="ov-age num">{elapsed}</span>
  const named = <WaitsLink on={doing === 'Model'} failed={null}>{model && <ProviderMark model={model} size={12} />}<span>{model ? `${model.next ? 'Next: ' : ''}${modelName(model)}` : 'Choose model'}</span></WaitsLink>
  const level = model && <WaitsLink on={doing === 'Reasoning'} failed={null}>{levelName(model.effort)}</WaitsLink>
  const body = (
    <>
      <button className="run-pick" role="checkbox" aria-label={`Select ${title}`} aria-checked={selected} onClick={() => toggle([s])}>
        <i className={`st ${shown}`} /><span className="run-box">{selected && <Icon name="tick" size={14} />}</span>
      </button>
      <div className="run-two">
        <div className="run-name">
          {/* What it takes of a press is the whole row (running.css), under the row's other controls. */}
          <button className="ov-main" data-opens={selecting ? undefined : s.id} {...(desktop ? press : {})} onClick={() => selecting ? toggle([s]) : onOpen(s.id)}>
            <span className="ov-title" dir="auto">{title}</span>
          </button>
          {!desktop && clock}
        </div>
        <div className="run-says">
          <span className="ov-line" dir="auto">{shown === 'unheard' ? <Said state={shown}>{unheardWords(s)}</Said> : s.lastStep ? names(s.lastStep) : 'Working'}</span>
          {/* On touch both are changed from the menu a hold opens: two targets a finger can take have no room in the line. */}
          {(desktop || model) && <span className="run-model">
            <span aria-hidden="true">·</span>
            {desktop ? <button aria-label={`Change model for ${title}`} title="Change model" disabled={busy} onClick={e => act('Model', [s], e.currentTarget)}>{named}</button> : named}
            {model && <><span aria-hidden="true">·</span>{desktop ? <button aria-label={`Change reasoning for ${title}`} title="Change reasoning" disabled={busy} onClick={e => act('Reasoning', [s], e.currentTarget)}>{level}</button> : level}</>}
          </span>}
        </div>
        {extensions.map(e => e.OverviewNote && <e.OverviewNote key={e.id} session={s} />)}
      </div>
      {desktop && clock}
      {!selecting && <div className="run-tools">
        <StopRuns runs={[s]} act={act} busy={busy} on={doing === 'Stop'} square="alone" />
        {desktop && dismiss}
      </div>}
    </>
  )
  const row = `run-row${fade ? ' arriving' : ''}`
  if (desktop) return <div className={row} data-row-action="" data-selected={selected} data-doing={doing ?? undefined}>{body}</div>
  return <div className={`${row} run-touch`} data-row-action="" data-selected={selected} data-doing={doing ?? undefined}>
    {/* A hold opens the run's menu: Select starts a selection with it (Stop stays on the row). */}
    <HoldRow className="run-hold" label={title} title={title} actions={!selecting && [
      { id: 'select', label: 'Select', icon: 'tick', run: () => toggle([s]) },
      { id: 'model', label: 'Change Model', icon: 'model', disabled: busy, run: (row) => act('Model', [s], row) },
      model && { id: 'reasoning', label: 'Change Reasoning', icon: 'bulb', disabled: busy, run: (row) => act('Reasoning', [s], row) },
      { id: 'dismiss', label: 'Dismiss', icon: 'close', tone: 'destructive', why: 'Hide this row without stopping the run', run: () => onDismiss(s, true) },
    ]} disabled={selecting}>{body}</HoldRow>
  </div>
})

export function Running({ items, known, ...row }: Props) {
  const machine = useMachineName()
  const [picked, setPicked] = useState(new Set<string>())
  const [failed, setFailed] = useState<Array<{ key: string; why: string; retry: () => void }>>([])
  const [mode, setMode] = useState(false)
  const [doing, setDoing] = useState<{ kind: RunAction; runs: Set<string> } | null>(null)
  const busy = doing !== null
  const [menu, setMenu] = useState<SheetSpec | null>(null)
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
    if (!selecting || menu) return
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) clear() }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [selecting, menu])

  const apply = async (runs: SessionSummary[], kind: RunAction, execute: Apply) => {
    if (lock.current) return
    lock.current = true
    const failures = new Set<string>()
    const keys = new Set(runs.map(runKey))
    setDoing({ kind, runs: keys })
    setFailed(all => all.filter(f => !keys.has(f.key)))
    try {
      // Bound concurrent bot commands. On partial success only the failed runs stay selected.
      for (let i = 0; i < runs.length; i += 4) {
        await Promise.all(runs.slice(i, i + 4).map(async s => {
          try { await execute(s) } catch (e) {
            const key = runKey(s)
            failures.add(key)
            // Said on the run it is about, however many were asked at once.
            setFailed(all => [...all, { key, why: failureText(e, kind === 'Stop' ? 'The run did not stop.' : `${kind} was not changed.`), retry: () => void apply([s], kind, execute) }])
          }
        }))
      }
      if (!failures.size) store.notice(kind === 'Stop' ? 'Stop requested.' : `${kind} set for the next step.`)
      if (selecting) {
        setMode(false)
        setPicked(prev => {
          const next = new Set(prev)
          for (const s of runs) if (!failures.has(runKey(s))) next.delete(runKey(s))
          return next
        })
      }
    } finally { lock.current = false; setDoing(null) }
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
      if (kind === 'Stop') return void apply(runs, kind, stopRun)
      const spec: SheetSpec = { title: kind, at: below(anchor), tablet: true, groups: [[{ ...info('Loading'), loading: true }]] }
      setMenu(spec)
      const show = (list: SheetAction[]) => setMenu(open => open === spec ? { ...spec, groups: [list] } : open)
      void choices(kind, runs, execute => void apply(runs, kind, execute)).then(show, e => show([info(failureText(e))]))
    },
  })
  // While runs are picked their bar stands over the tabs: nothing in the list moves for it, and it is there however far he scrolls.
  const list = useRef<HTMLDivElement>(null), bar = useRef<HTMLButtonElement>(null), start = useRef<HTMLButtonElement>(null)
  const was = useRef(false)
  useLayoutEffect(() => {
    if (was.current !== selecting && document.activeElement === document.body) (selecting ? bar : start).current?.focus({ preventScroll: true })
    was.current = selecting
  }, [selecting])
  const over = selecting && list.current?.closest('.side-panel')?.querySelector('.dashboard-tabs')
  return <div ref={list} className="run-list" data-selecting={selecting}>
    {over && createPortal(<div className="run-bar" role="toolbar" aria-label="Selected runs">
      <b className="num">{selected.length}<span> selected</span></b>
      <button disabled={busy || !selected.length} aria-label="Change model" onClick={e => act('Model', selected, e.currentTarget)}><Waits on={doing?.kind === 'Model'} failed={null}>Model</Waits></button>
      <button disabled={busy || !selected.length} aria-label="Change reasoning" onClick={e => act('Reasoning', selected, e.currentTarget)}><Waits on={doing?.kind === 'Reasoning'} failed={null}>Reasoning</Waits></button>
      <StopRuns runs={selected} act={act} busy={busy || !selected.length} on={doing?.kind === 'Stop'} />
      <button ref={bar} className="run-select" onClick={clear}>Cancel</button>
    </div>, over)}
    {[...groups].map(([key, runs], i) => {
      const first = runs[0]!
      const project = first.project || 'Other'
      const count = runs.filter(s => picked.has(runKey(s))).length, all = count === runs.length
      return <Fragment key={key}>
        <h3 className="db-list-head run-head">
          <button className="run-group" role="checkbox" aria-label={`Select ${project} group`} aria-checked={all ? true : count ? 'mixed' : false} onClick={() => toggle(runs)}>
            <b dir="auto">{project}</b><span className="num">{runs.length}</span>{first.machine && <span className="run-on">{machine(first.machine)}</span>}
            {selecting && <span className="run-all">{all ? 'Clear' : 'Select all'}</span>}
          </button>
          {!i && !selecting && <button ref={start} className="run-select" onClick={() => setMode(true)}>Select</button>}
        </h3>
        <div className="db-card" role="group" aria-label={project}>
          {runs.map(s => <Run key={runKey(s)} {...row} s={s} selected={picked.has(runKey(s))} selecting={selecting} busy={busy} doing={doing?.runs.has(runKey(s)) ? doing.kind : null} toggle={toggle} act={act} arriving={known !== null && !known.has(s.id)} />)}
        </div>
        {runs.flatMap(s => failed.filter(f => f.key === runKey(s))).map(f => <FormError key={f.key} retry={f.retry} busy={busy} onDismiss={() => setFailed(all => all.filter(x => x !== f))}>{f.why}</FormError>)}
      </Fragment>
    })}
    {menu && <Sheet spec={menu} onClose={() => setMenu(null)} />}
  </div>
}
