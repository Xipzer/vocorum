// Terminal: a shell on one of his machines, on a page of its own (docs/terminal.md). Until a machine is ready its card
// says the one next step; a running shell has a red bar, and everywhere else in the app a red mark with End (ShellMark).

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { ApiError, call } from './api.ts'
import { MachineFace } from './MachineFace.tsx'
import { useAskAgent } from './AskAgent.tsx'
import { ChannelsButton } from './ChannelsButton.tsx'
import { CommandLine } from './CommandLine.tsx'
import { Confirm } from './Confirm.tsx'
import { EveryBrowser } from './EveryBrowser.tsx'
import { Icon, type IconName } from './icons.tsx'
import { agentless, NoAgents } from './ConnectComputer.tsx'
import { Empty } from './Empty.tsx'
import { useFleet } from './fleet.ts'
import { sessionActions } from './Sheet.tsx'
import { ConfirmElsewhere, useConfirmers } from './elsewhere.tsx'
import { canConfirm, confirmed } from './step-up.ts'
import { awaySince, useComputer } from './computer-away.ts'
import { store, useMachineName, useStore } from './store.ts'
import { goTo } from './layers.ts'
import { endShell, findShells, openShell, pickShell, pressKey, shellLeft, shellText, showShell, TERMINAL_FEATURE, TERMINAL_ROUTE, terminalUrl, usePicked, useShells, useUnheard, type Shell, type ShellKey } from './terminal-live.ts'
import { dateTime } from './text.ts'
import { isDesktop, PHONE, useMediaQuery } from './viewport.ts'
import { FormError } from './ErrorNote.tsx'
import { useHubGone } from './hub-away.ts'
import { NotLoaded } from './NotLoaded.tsx'
import { useRowsGlide } from './rows-glide.ts'
import { UnderHeader } from './panes.tsx'
import { Unread } from './LoadingRows.tsx'
import { Outlines } from './Outlines.tsx'
import { because, couldNotRead } from './failure.ts'
import { Waits, WaitsLink } from './WaitRing.tsx'
import { every } from './seconds.ts'
import { Item } from './SettingsKit.tsx'
import { Switch } from './Switch.tsx'

type Status = { hub_on: boolean; machine_on: boolean; /** The machine's own switch is turned from here. */ switches?: boolean; /** Why there can be none on it. */ missing?: string; online: boolean; level_ok: boolean; /** What brings the hub to that level, run on its own computer. */ level_commands?: string[]; session: { opened_at: number; device: string; /** This device's own, waiting for it. */ left?: boolean } | null }
type Entry = { session: string; kind: 'open' | 'command' | 'note' | 'close'; text: string | null; device: string; at: number }

const LACKS: Record<string, string> = {
  windows: 'Needs a newer Kimaki',
  old: 'Needs Windows 10 version 1809 or newer',
  shell: 'Needs bash or zsh',
  trying: 'Looking whether one can run on it',
  admin: 'Not while Kimaki runs as administrator there',
  locked: 'PowerShell is restricted on it',
  part: 'A part it needs does not run there',
}

const ABSENT: Status = { hub_on: false, machine_on: false, online: false, level_ok: true, session: null }

// The hub's refusal codes, in his words.
const REASON: Record<string, string> = {
  hub_off: 'The terminal is off for this machine on the hub.',
  machine_off: 'The terminal is off on the machine itself.',
  offline: 'The machine is offline.',
  level: 'First, every browser has to pair with this hub.',
  not_private: 'Open the app over your private network to use the terminal.',
}
// A passkey he put away himself is not a failure.
/** `what` was not done, and why; a refusal of the hub's own says it alone, and a passkey he put away says nothing. */
const said = (what: string, e: unknown) => (e instanceof ApiError && e.reason && REASON[e.reason]) || (e instanceof Error && /^(NotAllowed|Abort)Error$/.test(e.name) ? null : because(what, e))

/** What a terminal event is about, whatever the case of the machine's name. */
const about = (machine: string, data: unknown) => (data as { machine?: string } | undefined)?.machine?.toLowerCase() === machine.toLowerCase()

function useStatus(machine: string, unheard: boolean) {
  const [status, setStatus] = useState<Status | null>(null)
  // `unread`: its state could not be read. What a press of his came to stands until he presses again.
  const [problem, setProblem] = useState<{ words: string; unread?: true } | null>(null)
  const online = useStore((d) => d.machines.find((m) => m.name === machine)?.online !== false)
  const read = useCallback(() => call<Status>(terminalUrl(machine)).then((s) => { setStatus(s); setProblem((was) => (was?.unread ? null : was)) }, (e) => {
    // It has a category here, but no bot of it has ever come.
    if (e instanceof ApiError && e.status === 404) setStatus(ABSENT)
    else setProblem((was) => (was && !was.unread ? was : { words: (e instanceof ApiError && e.reason && REASON[e.reason]) || couldNotRead("Couldn't load its state.", e), unread: true }))
  }), [machine])
  useEffect(() => {
    void read()
    const off = store.onEvent((type, data) => { if (type === 'TERMINAL_UPDATE' && about(machine, data)) void read() })
    return () => void off()
  }, [read, machine, online, unheard])
  // The machine's own switch is turned on there: nothing tells the app, so it looks while it waits for it.
  const waits = Boolean(status?.hub_on && !status.missing && (!status.machine_on || !status.online))
  useEffect(() => {
    if (!waits) return
    const timer = window.setInterval(() => { if (!document.hidden) void read() }, 4000)
    return () => window.clearInterval(timer)
  }, [waits, read])
  return { status, problem, setProblem, read }
}

/** One machine and its one next step. */
function Setup({ machine, onLevel }: { machine: string; onLevel: (lacks: string[] | null) => void }) {
  const name = useMachineName()(machine)
  const unheard = useUnheard().includes(machine)
  const { status, problem, setProblem, read } = useStatus(machine, unheard)
  const online = useStore((d) => d.machines.find((m) => m.name === machine)?.online !== false) && status?.online === true
  const gone = useHubGone()
  const [doing, setDoing] = useState<'off' | 'on' | null>(null)
  const busy = doing !== null
  const level = status && status !== ABSENT && !status.missing ? (status.level_ok ? '' : (status.level_commands ?? []).join('\n') || ' ') : undefined
  useEffect(() => { if (level !== undefined) onLevel(level ? level.split('\n').filter((c) => c.trim()) : null) }, [level, onLevel])
  const act = async (undone: string, run: () => Promise<unknown>, what: 'off' | 'on' = 'on') => {
    setDoing(what)
    setProblem(null)
    try { await run() } catch (e) { const words = said(undone, e); setProblem(words ? { words } : null) } finally { setDoing(null); void read() }
  }
  const computer = useComputer(machine)
  const url = terminalUrl(machine)
  const turn = (on: boolean) => act(on ? 'Not turned on.' : 'Not turned off.', () => on
    ? confirmed(`${url}/confirm`, { action: 'switch' }, { route: url, method: 'PUT', body: { on } })
    : call(url, { method: 'PUT', json: { on } }), on ? 'on' : 'off')
  const off = !status?.missing && (!status?.hub_on || (status.switches && !status.machine_on))
  const waits = status?.hub_on && online && !status.machine_on && !status.switches && !status.missing
  const ready = status?.hub_on && online && status.machine_on
  const words = unheard ? 'The shell ends once the hub hears of it' : !status ? '' : !online ? awaySince(computer) : status.missing ? LACKS[status.missing] ?? 'No terminal on this computer' : !status.hub_on ? 'Off' : off ? 'On in the hub only' : waits ? `On in the hub. Run this on ${name} too`
    : status.session?.left ? 'Reconnecting' : status.session ? `Open on ${status.session.device} since ${dateTime(status.session.opened_at)}. Opening it here ends that one.` : 'Ready'
  const { here } = useConfirmers()
  const held = busy || !here || !canConfirm() || status?.level_ok === false
  return (
    <li className="tm-machine" aria-label={name}>
      <MachineFace machine={machine} named />
      <span className="tm-machine-words">
        <b>{name}</b>
        <span>{status || (problem && !(problem.unread && gone)) ? words : <Unread of="Ready · Turn off" />}{status?.hub_on && <> · <button type="button" className="link-button" disabled={busy} aria-label={`Turn off on ${name}`} onClick={() => void turn(false)}><WaitsLink on={doing === 'off'} failed={!!problem}>Turn off</WaitsLink></button></>}</span>
      </span>
      {ready && <button type="button" className="button primary" disabled={held} aria-label={`Open on ${name}`} onClick={() => void act('Not opened.', () => openShell(machine).then(() => pickShell(machine)))}><Waits on={doing === 'on'} failed={!!problem}>Open</Waits></button>}
      {online && off && <button type="button" className="button" disabled={held} aria-label={`Turn on for ${name}`} onClick={() => void turn(true)}><Waits icon="key" size={18} on={doing === 'on'} failed={!!problem}>Turn on</Waits></button>}
      {waits && <CommandLine text="kimaki terminal on" />}
      {problem?.unread ? <NotLoaded line className="tm-problem" reads={() => void read()} meanwhile={null}>{problem.words}</NotLoaded> : <FormError>{problem?.words}</FormError>}
    </li>
  )
}

/** Whether a computer has a terminal, on its own page: turning it on asks for his passkey. */
export function TerminalSwitch({ machine }: { machine: string }) {
  const { status, problem, setProblem, read } = useStatus(machine, false)
  const [doing, setDoing] = useState(false), { here } = useConfirmers()
  const url = terminalUrl(machine)
  const turn = async (on: boolean) => {
    setDoing(true)
    setProblem(null)
    try {
      await (on ? confirmed(`${url}/confirm`, { action: 'switch' }, { route: url, method: 'PUT', body: { on } }) : call(url, { method: 'PUT', json: { on } }))
    } catch (e) { const words = said(on ? 'Not turned on.' : 'Not turned off.', e); setProblem(words ? { words } : null) } finally { setDoing(false); void read() }
  }
  const on = Boolean(status?.hub_on)
  return <><Item label="Allow terminal" note="Ends after 2 hours. What ran is kept."><Switch label="Terminal" checked={on} saving={doing} disabled={!status || Boolean(status.missing) || (!on && (!here || !canConfirm()))} onChange={(next) => void turn(next)} /></Item><FormError>{problem?.words}</FormError></>
}

/** Asked before what ran in one session is gone. */
function Removing({ of, onClose }: { of: Entry & { machine: string }; onClose: () => void }) {
  const name = useMachineName()(of.machine)
  const [problem, setProblem] = useState<string | null>(null)
  const remove = () => {
    setProblem(null)
    return call(`${terminalUrl(of.machine)}/history/${encodeURIComponent(of.session)}`, { method: 'DELETE' }).then(onClose, (e) => { setProblem(because('Not removed.', e)); return false })
  }
  return (
    <Confirm title="Remove this session?" action="Remove" danger onCancel={onClose} onConfirm={remove}>
      <p>What ran goes from the hub. Its nightly backups can keep it up to five weeks.</p>
      <p>The shell's own history on {name} stays.</p>
      <FormError>{problem}</FormError>
    </Confirm>
  )
}

/** A note or a next step that comes moves what stands below it in one glide. */
function Body({ children }: { children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null)
  useRowsGlide(body)
  return <div ref={body} className="tm-body">{children}</div>
}

/** What ran, the newest first: on one machine, or on them all. */
function Record({ machines }: { machines: string[] }) {
  const machineName = useMachineName()
  const [entries, setEntries] = useState<Array<Entry & { machine: string }> | null>(null)
  // The machines whose list did not come; "nothing has run" is said only of those that answered.
  const [silent, setSilent] = useState<string[]>([])
  const [again, setAgain] = useState(0)
  const [removing, setRemoving] = useState<Entry & { machine: string } | null>(null)
  const key = machines.join('\n')
  useEffect(() => {
    let live = true
    const read = () => void Promise.all(machines.map((machine) => call<{ entries: Entry[] }>(`${terminalUrl(machine)}/history`).then((r) => r.entries.map((e) => ({ ...e, machine })),
      // One with a category and no bot has run nothing.
      (e) => e instanceof ApiError && e.status === 404 ? [] : null)))
      .then((all) => {
        if (!live) return
        const missing = machines.filter((_, i) => !all[i])
        setSilent(missing)
        // A list that came before stays for a machine that does not answer now.
        setEntries((was) => [...all.flatMap((list) => list ?? []), ...(was ?? []).filter((e) => missing.includes(e.machine))].sort((a, b) => b.at - a.at))
      })
    read()
    const off = store.onEvent((type, data) => { if (type === 'TERMINAL_UPDATE' && machines.some((m) => about(m, data))) read() })
    return () => { live = false; void off() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, again])
  if (!entries) return <Outlines of="ran" label="Loading what ran" />
  const failed = silent.length > 0 && <div className="tm-unread"><NotLoaded line={entries.length > 0} reads={() => setAgain((n) => n + 1)} meanwhile={entries.length ? null : <Outlines of="ran" label="Loading what ran" />}>{silent.length === machines.length ? "Couldn't load what ran." : `Couldn't load what ran on ${silent.map(machineName).join(', ')}.`}</NotLoaded></div>
  if (failed && !entries.length) return failed
  const asking = removing && <Removing of={removing} onClose={() => setRemoving(null)} />
  if (!entries.length) return <>{asking}<Empty icon="clock" title="Nothing has run yet">Commands from the terminal are kept here, with secrets masked.</Empty></>
  // The newest of each session, where it has its Remove.
  const newest = new Map(entries.map((e, i) => [e.session, i] as const).reverse())
  return (<>
    {asking}
    {failed}
    <ol className="tm-record" aria-label="What ran">
      {entries.map((e, i) => (
        <li key={i} className={e.kind}>
          <span className="num">{dateTime(e.at)}</span>
          {machines.length > 1 && <span className="tm-record-machine">{machineName(e.machine)}</span>}
          <span className="tm-record-what">{e.kind === 'command' ? <code>{e.text}</code> : e.kind === 'open' ? `${e.text === 'back' ? 'Back' : 'Opened'} from ${e.device}` : e.text ?? 'Ended'}</span>
          {newest.get(e.session) === i && <button type="button" className="link-button tm-remove" aria-label={`Remove the session of ${dateTime(e.at)}`} onClick={() => setRemoving(e)}>Remove</button>}
        </li>
      ))}
    </ol>
  </>)
}

function Left({ shell }: { shell: Shell }) {
  const [, turn] = useState(0)
  useEffect(() => every(10_000, () => turn((n) => n + 1)), [])
  return <span className="tm-left num">{shell.away ? 'Reconnecting' : shellLeft(shell)}</span>
}

function End({ shell }: { shell: Shell }) {
  const name = useMachineName()(shell.machine)
  return <button type="button" className="button tm-end" aria-label={`End the shell on ${name}`} onClick={() => endShell(shell.machine)}>End</button>
}

function Screen({ shell }: { shell: Shell }) {
  const box = useRef<HTMLDivElement>(null)
  // A computer's keys go to it at once; on a phone the keyboard waits for a tap.
  useLayoutEffect(() => showShell(shell.machine, box.current!, isDesktop()), [shell.machine, shell.startedAt])
  return <div className="tm-screen" ref={box} />
}

const KEYS: Array<{ key: ShellKey; label?: string; icon?: IconName; name?: string; again?: true }> = [
  { key: 'esc' }, { key: 'tab' }, { key: 'ctrl' }, { key: '|', name: 'Pipe' }, { key: '/', name: 'Slash' }, { key: '-', name: 'Dash' },
  { key: 'left', label: '←', name: 'Left', again: true }, { key: 'up', label: '↑', name: 'Up', again: true }, { key: 'down', label: '↓', name: 'Down', again: true }, { key: 'right', label: '→', name: 'Right', again: true },
  { key: 'paste' },
]
/** What a phone's keyboard has not. A press never takes the keyboard away; a held arrow goes on. */
function Keys({ shell }: { shell: Shell }) {
  const held = useRef(0)
  const rest = () => window.clearTimeout(held.current)
  useEffect(() => rest, [])
  const hold = (key: ShellKey) => { pressKey(shell.machine, key); held.current = window.setTimeout(() => hold(key), 70) }
  const down = (key: ShellKey, again?: true) => (e: PointerEvent) => {
    e.preventDefault()
    if (again) held.current = window.setTimeout(() => hold(key), 400)
  }
  return (
    <div className="tm-keys" role="toolbar" aria-label="Terminal keys" data-swipe="off">
      {KEYS.map(({ key, label, name, again }) => (
        <button type="button" key={key} aria-label={name} aria-pressed={key === 'ctrl' ? shell.ctrl : undefined} onMouseDown={(e) => e.preventDefault()}
          onPointerDown={down(key, again)} onPointerUp={rest} onPointerCancel={rest} onPointerLeave={rest} onClick={() => pressKey(shell.machine, key)}>{label ?? key}</button>
      ))}
    </div>
  )
}

export function TerminalPage({ onMenu, onOpen }: { onMenu: () => void; onOpen: (id: string) => void }) {
  const offered = useStore((d) => d.state?.features?.includes(TERMINAL_FEATURE) === true)
  // Not read yet, or not to be had, those the hub's own start named: none is said only of an answer.
  const { machines } = useFleet(), noAgents = useStore(agentless)
  const machineName = useMachineName()
  const shells = useShells(), picked = usePicked()
  const phone = useMediaQuery(PHONE)
  const touch = useMediaQuery('(pointer: coarse)')
  const [record, setRecord] = useState(false)
  const { here } = useConfirmers()
  const [lacks, setLacks] = useState<string[] | null>(null)
  // Every browser pairs now: each machine is read anew.
  const [again, setAgain] = useState(0)
  const asking = useAskAgent()
  const shell = shells.find((s) => s.machine === picked) ?? (picked ? undefined : shells.at(-1))
  const names = machines.map((m) => m.name)
  const one = shells.length > 0 && !shell && picked ? [picked] : names
  const ask = (from: Element) => shell && asking.ask({ threads: [], text: `From a shell on ${machineName(shell.machine)}:\n\`\`\`\n${shellText(shell.machine).slice(-3000).replaceAll('```', "'''")}\n\`\`\`\nWhat is wrong here?` }, from)
  const tool = (icon: IconName, label: string, run: (from: Element) => void, pressed?: boolean): ReactNode => (
    <button type="button" className="icon-button" aria-label={label} title={label} aria-pressed={pressed} onClick={(e) => run(e.currentTarget)}><Icon name={icon} /></button>
  )
  const live = shell && !shell.ended
  const title = live ? `Live shell on ${machineName(shell.machine)}` : shell ? `Ended on ${machineName(shell.machine)}` : 'Terminal'
  // A phone's header is the red bar.
  const red = phone && live && !record
  return (
    <section className={`chat terminal-page${red ? ' live' : ''}`} aria-label="Terminal">
      <header className="chat-header">
        <ChannelsButton onMenu={onMenu} />
        <div className="chat-titles">
          <span className="chat-title">{!phone && <Icon name="terminal" size={20} className="title-icon" />}<span className="title-text">{phone && !record ? title : record ? 'What ran' : 'Terminal'}</span></span>
          {red && <span className="chat-sub" role="status"><Left shell={shell} /></span>}
          {phone && shell?.ended && !record && <span className="chat-sub" role="status">{shell.ended}</span>}
        </div>
        {!phone && shells.length > 0 && (
          <span className="tm-tabs" role="group" aria-label="Machines">
            {names.map((name) => {
              const its = shells.find((s) => s.machine === name)
              return <button type="button" key={name} aria-pressed={(shell?.machine ?? picked) === name} data-live={its && !its.ended ? '' : undefined} onClick={() => { setRecord(false); pickShell(name) }}><i />{machineName(name)}</button>
            })}
          </span>
        )}
        <span className="chat-actions">
          {offered && !red && tool('clock', 'What ran', () => setRecord(!record), record)}
          {live && !phone && !record && tool('robot', 'Ask an agent about this', ask)}
          {red && <End shell={shell} />}
          {phone && shell?.ended && !record && <button type="button" className="button" onClick={() => endShell(shell.machine)}>Close</button>}
          {!phone && tool('close', 'Close', () => { if (history.state?.vocorumRoute > 1) history.back(); else goTo('#/') })}
        </span>
      </header>
      {!phone && shell && !record && (
        <div className={`tm-bar${live ? '' : ' ended'}`} role="status">
          <Icon name={live ? 'terminal' : 'stop'} size={18} />
          <b>{title}</b>
          {live ? <Left shell={shell} /> : <span className="tm-left">{shell.ended}</span>}
          {live ? <End shell={shell} /> : <button type="button" className="button" onClick={() => endShell(shell.machine)}>Close</button>}
        </div>
      )}
      {record ? <Body key="record"><Record machines={shell ? [shell.machine] : one} /></Body>
        : shell ? <><Screen shell={shell} />{touch && live && <Keys shell={shell} />}</>
          : !offered || !names.length ? offered && noAgents ? <NoAgents icon="server" title="No machines yet" /> : <Empty icon={offered ? 'server' : 'terminal'} title={offered ? 'No machines connected' : 'This hub has no terminal'} />
            : (
              <Body key="setup">
                <div className="tm-setup">
                  {!lacks ? <p className="tm-lead">Each machine is set up once.</p>
                    : <EveryBrowser lead={REASON['level']!} className="tm-lead" commands={lacks} onClosed={() => setAgain((n) => n + 1)} />}
                  <ul>{one.map((name) => <Setup key={`${name} ${again}`} machine={name} onLevel={setLacks} />)}</ul>
                  {lacks ? null : !here ? <div className="confirm-elsewhere"><ConfirmElsewhere url="#/x/terminal" verb="Open" className="button primary" /></div> : !canConfirm() && <p className="tm-problem">Update the app to use the terminal here.</p>}
                  <div className="tm-rules"><Icon name="shield" size={18} />
                    <ul>
                      <li>This is a full shell: it can do all that you can on that computer.</li>
                      <li>Each session needs your passkey, and your other devices are told of it.</li>
                      <li>It ends after 15 minutes without typing, or 2 hours in all.</li>
                      <li>What ran is kept until you remove it, with the secrets it recognises masked.</li>
                    </ul>
                  </div>
                </div>
              </Body>
            )}
      {asking.card}
    </section>
  )
}

/** Shells left when the app closed or reloaded are picked up again, once it knows the hub offers them. */
export function useLeftShells() {
  const offered = useStore((d) => d.state?.features?.includes(TERMINAL_FEATURE) === true)
  useEffect(() => { if (offered) findShells() }, [offered])
}

/** Anywhere else in the app: which shells are open, the way back, and End. In the channel list, and on a phone under
 *  the header of the page he is on (as a call is). */
export function ShellMark({ place, current, onOpen }: { place: 'list' | 'page'; current: string | null; onOpen: (id: string) => void }) {
  const phone = useMediaQuery(PHONE)
  const machineName = useMachineName()
  const live = useShells().filter((s) => !s.ended)
  const last = live.at(-1)
  if (!last || (place === 'page' && !phone) || (current === TERMINAL_ROUTE && (place === 'page' || !phone))) return null
  const words = live.length === 1 ? `Live shell on ${machineName(last.machine)}` : `${live.length} live shells`
  const mark = (
    <div className={`shell-mark${place === 'page' ? ' on-page' : ''}`} role="group" aria-label="Terminal" data-swipe="off">
      <button type="button" className="shell-mark-where" title={words} onClick={() => { pickShell(last.machine); onOpen(TERMINAL_ROUTE) }}>
        <Icon name="terminal" size={18} /><span><b>{words}</b><Left shell={last} /></span>
      </button>
      <button type="button" className="button tm-end" aria-label={live.length === 1 ? `End the shell on ${machineName(last.machine)}` : 'End all shells'} onClick={() => { for (const s of live) endShell(s.machine) }}>{live.length === 1 ? 'End' : 'End all'}</button>
    </div>
  )
  return place === 'page' ? <UnderHeader>{mark}</UnderHeader> : mark
}
