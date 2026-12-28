// The running threads (Agents, Running). A selection belongs to this list, never the sidebar.
import { Fragment, memo, useEffect, useRef, useState } from 'react'
import type { SessionSummary } from './api.ts'
import { FormError } from './ErrorNote.tsx'
import { extensions } from './extensions.tsx'
import { failureText } from './failure.ts'
import { Icon } from './icons.tsx'
import { shownState } from './background.ts'
import { modelName, ProviderMark } from './providers.tsx'
import { choices, stopRun, levelName, runKey, supportsStop, type Apply, type RunAction } from './run-actions.tsx'
import { useRunAge } from './message-age.ts'
import { below, Sheet, usePress, type SheetAction, type SheetSpec } from './Sheet.tsx'
import { useStable } from './stable.ts'
import { STATE_WORDS } from './state-words.ts'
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
  // On touch the clock stands straight after the title, in the row's own line (running.css); a desktop keeps it at the row's end, where its tools come.
  const clock = <span className="ov-age num">{elapsed}</span>
  const body = (
    <>
      <button className="run-pick" role="checkbox" aria-label={`Select ${title}`} aria-checked={selected} onClick={() => toggle([s])}>
        <i className={`st ${shown}`} /><span className="run-box">{selected && <Icon name="tick" size={14} />}</span>
      </button>
      <button className="ov-main" data-opens={selecting ? undefined : s.id} {...(desktop ? press : {})} onClick={() => selecting ? toggle([s]) : onOpen(s.id)}>
        <span className="ov-title" dir="auto">{title}</span>
        {!desktop && clock}
        <span className="ov-line" dir="auto">{shown === 'unheard' ? <Said state={shown}>{unheardWords(s)}</Said> : s.lastStep ? names(s.lastStep) : 'Working'}</span>
      </button>
      <div className="run-model">
        <button aria-label={`Change model for ${title}`} title="Change model" disabled={busy} onClick={e => act('Model', [s], e.currentTarget)}>
          <WaitsLink on={doing === 'Model'} failed={null}>{model && <ProviderMark model={model} size={14} />}<span>{model ? `${model.next ? 'Next: ' : ''}${modelName(model)}` : 'Choose model'}</span></WaitsLink>
        </button>
        {model && <><span>·</span><button aria-label={`Change reasoning for ${title}`} title="Change reasoning" disabled={busy} onClick={e => act('Reasoning', [s], e.currentTarget)}><WaitsLink on={doing === 'Reasoning'} failed={null}>{levelName(model.effort)}</WaitsLink></button></>}
      </div>
      {desktop && clock}
      {!selecting && <div className="run-tools">
        <StopRuns runs={[s]} act={act} busy={busy} on={doing === 'Stop'} square={desktop ? 'alone' : undefined} />
        {desktop && dismiss}
      </div>}
      {extensions.map(e => e.OverviewNote && <e.OverviewNote key={e.id} session={s} />)}
    </>
  )
  const row = `ov-item run-row${fade ? ' arriving' : ''}`
  if (desktop) return <div className={row} data-row-action="" data-selected={selected} data-doing={doing ?? undefined}>{body}</div>
  return <div className={`${row} run-touch`} data-row-action="" data-selected={selected} data-doing={doing ?? undefined}>
    {/* A hold opens the run's menu: Select starts a selection with it (Stop and the model stay on the row). */}
    <HoldRow card className="ov-hold" label={title} title={title} actions={!selecting && [
      { id: 'select', label: 'Select', icon: 'tick', run: () => toggle([s]) },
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
  return <>
    <div className="run-head" data-selecting={selecting}>
      <h3><Icon name="running" size={16} className="ov-section-icon" />{selecting ? `${selected.length} selected` : <>{items.every((s) => shownState(s) === 'unheard') ? STATE_WORDS.unheard : 'Running'} <span className="num">{items.length}</span></>}</h3>
      {selecting && <div className="run-bar">
        <button disabled={busy || !selected.length} aria-label="Change model" onClick={e => act('Model', selected, e.currentTarget)}><Waits on={doing?.kind === 'Model'} failed={null}>Model</Waits></button>
        <button disabled={busy || !selected.length} aria-label="Change reasoning" onClick={e => act('Reasoning', selected, e.currentTarget)}><Waits on={doing?.kind === 'Reasoning'} failed={null}>Reasoning</Waits></button>
        <StopRuns runs={selected} act={act} busy={busy || !selected.length} on={doing?.kind === 'Stop'} />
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
          <b dir="auto">{project}</b><span>{runs.length}</span>{first.machine && <span>{machine(first.machine)}</span>}
        </button>
        {runs.map(s => <Fragment key={runKey(s)}>
          <Run {...row} s={s} selected={picked.has(runKey(s))} selecting={selecting} busy={busy} doing={doing?.runs.has(runKey(s)) ? doing.kind : null} toggle={toggle} act={act} arriving={known !== null && !known.has(s.id)} />
          {failed.filter(f => f.key === runKey(s)).map(f => <FormError key={f.key} retry={f.retry} busy={busy} onDismiss={() => setFailed(all => all.filter(x => x !== f))}>{f.why}</FormError>)}
        </Fragment>)}
      </Fragment>
    })}
    {menu && <Sheet spec={menu} onClose={() => setMenu(null)} />}
  </>
}
