// Settings, Setup and health: for the hub's owner, what is set up, what is not yet and what went
// wrong, in plain words, from the hub's own checks (src/setup-health.ts). Rows that need him come
// first in each group; those that are fine are one line until he wants them. A row whose fix is a page of the app's own has its button; "Check my servers"
// sends him to Discord to read his server list, and Discord sends him back to /settings/setup;
// "Bring over" starts the import of a server the hub computer's bot is in. A computer that is no
// machine, or a server he does not want, can be ignored; ignored rows are counted in that line. A
// machine's projects row opens New project or Add existing folders there (NewProject.tsx).

import { awayAround, awayState } from './computer-away.ts'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { CommandLine } from './CommandLine.tsx'
import { EveryBrowser } from './EveryBrowser.tsx'
import { api, type SetupHealth, type SetupHealthRow } from './api.ts'
import { Icon, type IconName } from './icons.tsx'
import { noAgentYet, useConnectComputer } from './ConnectComputer.tsx'
import { Outlines } from './Outlines.tsx'
import { useWhenCut } from './hub-away.ts'
import { known, useKnown, useWhenBack } from './known.ts'
import { liveFleet, offersProjects, oneChat, visibleHome } from './home-machine.ts'
import { lastRead } from './last-read.ts'
import { writeEntry } from './layers.ts'
import { native } from './native.ts'
import { ProjectDialogs, ProjectsPage, ProjectsRootDialog } from './NewProject.tsx'
import { store, useMachineName, useStore } from './store.ts'
import { Behind, DoesActs, DoesButtons, Group, Item, message, Page, Thing, useRoomy, type Does } from './SettingsKit.tsx'
import { MachineFace, MachineFaces } from './MachineFace.tsx'
import { MeasureBar } from './Measure.tsx'
import { ExtrasGroup, ExtrasRow, offersAlerts } from './Extras.tsx'
import { FormError } from './ErrorNote.tsx'
import { Fold } from './Fold.tsx'
import { useBring } from './FromDiscord.tsx'
import { MoveRows, useMove } from './MoveFromDiscord.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { TalkRow, TalkSetup } from './TalkSetup.tsx'
import { relative } from './time-format.ts'
import { fromHome } from './text.ts'
import { StateSign } from './state-sign.tsx'
import { VoiceNotesGroup, VoiceNotesRow } from './VoiceNotesHere.tsx'
import { Waits } from './WaitRing.tsx'
import { openOutside } from './outside.ts'
import { inSentence } from './direction.ts'

const GROUPS: Array<{ id: SetupHealthRow['group']; title: string }> = [
  { id: 'discord', title: 'Discord' },
  { id: 'machines', title: 'Machines' },
  { id: 'security', title: 'Security' },
  { id: 'hub', title: 'Hub' },
]
const knownHealth = known<SetupHealth>()
// The hub takes seconds to look at everything: until then the page says what it found last, and when.
const lastHealth = lastRead<SetupHealth>('setup-health')
const lastNeeds = lastRead<number>('setup-health-needs')
/** How many things need him, as this page said last: for its row in the list of Settings, which asks the hub nothing. The checks of
 *  another day say nothing about now. */
export function needsKnown() {
  const last = lastNeeds.get()
  return last && Date.now() - last.at < 86_400_000 ? last.value : 0
}
const ORDER = { problem: 0, todo: 1, done: 2 }
// After he comes back from Discord's sign-in, read again this long after each read that found nothing new
// (at 3 and 10 seconds) before saying nothing came back.
const AGAIN_MS = [3_000, 7_000]
const SUPPORTED_ACTIONS = new Set(['project-new', 'project-folders', 'discord-servers-check', 'discord-account-confirm', 'discord-server-import', 'cure'])

// The doctor's bots check counts registrations, including helpers. Only the
// live machine list can say who is online, and only state assigns Home.
function useMachineCheck(): SetupHealthRow {
  const machines = useStore(d => d.machines)
  const known = useStore(d => !!d.state?.machines.length)
  const home = useStore(d => d.state?.general_agent)
  const visible = useStore(d => !!visibleHome(d.state)), first = useStore(d => oneChat(d.state))
  // After a move from Discord it is a channel that came from there.
  const channel = useStore(d => d.state?.channels.find(c => c.id === home?.channel_id)?.name)
  const current = useStore(liveFleet), named = useMachineName()
  const row = (line: string, state: SetupHealthRow['state'] = 'todo'): SetupHealthRow =>
    ({ id: 'bots', group: 'machines', title: 'Machines', line, state })
  if (!current) return row('Waiting for the hub to confirm machine status.')

  const assigned = machines.find(m => m.name === home?.machine)
  if (!home && !known && !machines.length) {
    return row('No machine is connected yet. Set up Kimaki on the hub computer, then choose Check now.')
  }
  if (assigned?.online === false) return row(`${awayAround(assigned).join(named(assigned.name))}. ${assigned.away?.why === 'asleep' ? 'Wake or start it' : 'Start Kimaki on that computer'}, then choose Check now.`)
  if ((home && assigned?.online == null) || machines.every(m => m.online === null)) {
    return row('Waiting for machine status. If Kimaki is starting, let it finish, then choose Check now.')
  }
  const list = (all: string[]) => all.map(named).join(', ')
  const online = machines.filter(m => m.online).map(m => m.name)
  const offline = machines.filter(m => m.online === false).map(m => m.name)
  if (!online.length) return row(`Offline: ${list(offline)}. Start Kimaki on the machine, then choose Check now.`)
  // Only the setup of a hub's first computer gives it Home, in the first minutes. Where the computers came another way, or another
  // server is the home since, none ever has it, and nothing waits for one: each channel has its own computer.
  if (!home && first) return row(`Online: ${list(online)}. Its setup is not finished yet.`)
  if (home && !visible) return row(`${named(home.machine)} is online. The Home channel is unavailable. Check again when setup finishes.`)
  const others = online.filter(name => name !== home?.machine)
  const lines = !home ? [`Online: ${list(others)}.`] : [channel && channel !== 'general' ? `${named(home.machine)} is online and answers in ${inSentence(`#${channel}`)}.` : `${named(home.machine)} is online and assigned to Home #general.`]
  if (home && others.length) lines.push(`Also online: ${list(others)}.`)
  if (offline.length) lines.push(`Offline: ${list(offline)}.`)
  return row(lines.join(' '), 'done')
}

// Coming back from Discord's sign-in: the hub sends the browser to /settings/setup?discord_servers=ok
// or =failed. Read once at start, the address put back to the app's own, and Settings opened here.
export const SETUP_RETURN = '/settings/setup'
let returned: 'ok' | 'failed' | null = null
export function takeSetupReturn(): boolean {
  if (location.pathname !== SETUP_RETURN) return false
  const result = new URLSearchParams(location.search).get('discord_servers')
  returned = result === 'ok' ? 'ok' : 'failed'
  // The address goes through the app's one writer of addresses (layers.ts), in place.
  writeEntry(() => ({ push: false, url: '/', state: { ...history.state } }))
  return true
}

export function SetupHealthPage({ onOpen, onNeeds }: { onOpen: (section: string) => void; onNeeds: (things: number) => void }) {
  const [health, setHealth] = useState<SetupHealth | null>(() => knownHealth.get('') ?? lastHealth.get()?.value ?? null)
  useKnown(knownHealth, '', health)
  const latest = useRef<SetupHealth | null>(health)
  const [checking, setChecking] = useState(true)
  const [failed, setFailed] = useState<{ text: string; retry: () => unknown; unread?: boolean } | null>(null)
  const [back] = useState(() => {
    const r = returned
    returned = null
    return r
  })
  // In the app, Discord's sign-in opens in the browser and its answer goes to the hub from there. The
  // list's read time from before it, to tell on his return whether anything came back. The hub takes
  // seconds to read the list after the sign-in, so an unchanged list is read again before it is said.
  const away = useRef<{ before: string | null; tries: number } | null>(null)
  const later = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => void (later.current && clearTimeout(later.current)), [])
  const servers = useCallback(() => {
    setFailed(null)
    api.discordServersCheck().then(({ url }) => {
      if (!native) return location.assign(url)
      away.current = { before: latest.current?.servers_checked_at ?? null, tries: 0 }
      openOutside(url)
    }, () => setFailed({ text: "Couldn't open Discord's sign-in.", retry: servers }))
  }, [])
  const check = useCallback((fresh: boolean, returning = false): Promise<void> => {
    setChecking(true)
    // Beside what is known the note stands until an answer comes.
    setFailed((had) => (had?.unread && latest.current ? had : null))
    const viewer = store.viewerGuard()
    return api.setupHealth(fresh).then((next) => {
      if (!viewer()) return
      setFailed((had) => (had?.unread ? null : had))
      latest.current = next
      setHealth(next)
      lastHealth.set(next, next.checked_at)
      // Check now also refreshes Home and the live list. A late assignment
      // doesn't require a machine that offers project creation.
      if (fresh && store.data.state?.hub_owner) void store.loadState().catch(() => {})
      if (!returning || !away.current) return
      const { before, tries } = away.current
      if (next.servers_checked_at !== before) return void (away.current = null)
      if (later.current) clearTimeout(later.current)
      if (tries < AGAIN_MS.length) {
        away.current = { before, tries: tries + 1 }
        later.current = setTimeout(() => check(false, true), AGAIN_MS[tries])
        return
      }
      away.current = null
      setFailed({ text: "Discord didn't come back. Try from a browser that trusts your hub.", retry: servers })
    }, () => setFailed({ text: "Couldn't check the hub.", retry: () => check(true), unread: true })).finally(() => setChecking(false))
  }, [servers])
  useWhenBack(!!failed?.unread, () => void check(false))
  useWhenCut(() => void check(false))
  const [running, setRunning] = useState<string | null>(null)
  const [root, setRoot] = useState<{ machine: string; path: string } | null>(null)
  const [projects, setProjects] = useState<{ machine: string; existing: boolean } | null>(null)
  const run = (row: SetupHealthRow) => {
    const action = row.run
    if (!action || !SUPPORTED_ACTIONS.has(action.id)) return
    if (action.id === 'discord-servers-check') return servers()
    if (action.id === 'project-new' || action.id === 'project-folders') return setProjects({ machine: action.machine, existing: action.id === 'project-folders' })
    setRunning(row.id)
    setFailed(null)
    if (action.id === 'discord-account-confirm') return void api.confirmDiscordAccount(action.account).then(() => check(false), () => setFailed({ text: "Couldn't confirm your Discord account. Read your server list again on this device, then confirm.", retry: servers })).finally(() => setRunning(null))
    if (action.id === 'cure') return void api.cureHealth(action.of ?? row.id).then(() => check(true), (e) => setFailed({ text: message(e), retry: () => run(row) })).finally(() => setRunning(null))
    if (action.id !== 'discord-server-import') return
    api.bringServerOver(action.server).then(() => check(false), () => setFailed({ text: `Couldn't start bringing ${row.title} over.`, retry: () => run(row) })).finally(() => setRunning(null))
  }
  useEffect(() => {
    check(false)
    if (back === 'failed') setFailed({ text: "Couldn't read your Discord servers.", retry: servers })
    // From the app, Discord's sign-in is in the browser: read again when he comes back.
    const again = () => document.visibilityState === 'visible' && check(false, true)
    document.addEventListener('visibilitychange', again)
    return () => document.removeEventListener('visibilitychange', again)
  }, [check, servers, back])
  const [showAll, setShowAll] = useState(false)
  const connect = useConnectComputer()
  const theirs = useMove(), bring = useBring(), move = theirs ?? bring
  const checked = useMachineCheck()
  const none = useStore(noAgentYet)
  const here = useStore((d) => (offersAlerts(d) ? d.state?.device.id : null))
  // Nothing is connected, or this computer's own agent is down: what this page can do about it, in
  // place of what to do elsewhere.
  const mends = connect !== null && (none || connect.mends)
  const machine = mends ? { ...checked, line: connect.line } : checked
  const available = useStore(d => liveFleet(d) ? d.machines : null)
  const offered = (action: NonNullable<SetupHealthRow['run']>) =>
    action.id === 'project-new' || action.id === 'project-folders'
      ? offersProjects(available?.find(m => m.name === action.machine))
      : SUPPORTED_ACTIONS.has(action.id)
  // A server that works together with Discord has its row from there.
  const together = new Set(move?.servers.flatMap((id) => [`discord-server ${id}`, `discord-side ${id}`, 'discord-import']))
  if (move?.rows.some((r) => r.id === 'discord-phone')) together.add('devices')
  // And so have this device's alerts, in the list of what is not on yet.
  if (here) together.add(`alerts ${here}`)
  const checks = health?.rows.filter((r) => !together.has(r.id)).map(r => r.id === 'bots' ? machine : r) ?? []
  if (health && !checks.some(r => r.id === 'bots')) checks.push(machine)
  const ignore = (row: SetupHealthRow, ignored: boolean) => {
    setFailed(null)
    api.ignoreHealthRow(row.id, ignored).then(() => check(false), () => setFailed({ text: ignored ? `Couldn't hide ${row.title}.` : `Couldn't show ${row.title} again.`, retry: () => ignore(row, ignored) }))
  }
  // One that needed him while he looks stays where it is, with its tick: as it stood then is what gives it its place.
  const needed = useRef(new Map<string, SetupHealthRow['state']>()).current
  // A computer's projects have a card of their own. More folders that could be ones are an offer: nothing there needs him.
  const stands = (r: SetupHealthRow) => !!r.projects && !r.ignored, asks = (r: SetupHealthRow) => r.state !== 'done' && !r.ignored && !stands(r)
  for (const r of checks) if (asks(r) && !needed.has(r.id)) needed.set(r.id, r.state)
  // What he just moved ends where he looks, not among the fine ones.
  if (move?.rows.some((r) => !r.quiet || needed.has(r.id))) for (const r of move.rows) if (!needed.has(r.id)) needed.set(r.id, r.state)
  const hidden = checks.filter((r) => r.ignored).length, fine = checks.filter((r) => !r.ignored && !needed.has(r.id) && !stands(r)).length + (move?.rows.filter((r) => !needed.has(r.id)).length ?? 0)
  const open = checks.filter(asks).length + (move?.needs ?? 0)
  const rest = [fine && `${fine} fine`, hidden && `${hidden} ignored`].filter(Boolean).join(', ')
  const summary = !health ? '' : open ? `${open} ${open === 1 ? 'thing needs' : 'things need'} you.` : 'All set.'
  useEffect(() => {
    if (!health) return
    lastNeeds.set(open, health.checked_at)
    onNeeds(needsKnown())
  }, [health, open, onNeeds])
  const roomy = useRoomy(), named = useMachineName()
  /** What he can do about a row, as buttons in it or as rows on its page. */
  const acts = (r: SetupHealthRow): Does[] => [
    ...(r.id === 'answers' && r.state !== 'done' && theirs?.press ? [{ label: 'Move from Discord', icon: 'forward' as const, press: theirs.press }] : []),
    ...(r.open ? [{ label: r.open.label, icon: 'forward' as const, press: () => onOpen(r.open!.section) }] : []),
    ...(r.ignorable ? [{ label: r.ignored ? 'Show again' : 'Ignore', icon: r.ignored ? 'eye' as const : 'silent' as const, press: () => ignore(r, !r.ignored) }] : []),
    ...(r.alt ? [{ label: r.alt.label, icon: 'retry' as const, press: servers }] : []),
    ...(r.root && !r.ignored ? [{ label: 'Change folder', icon: 'folder' as const, press: () => setRoot(r.root!) }] : []),
    ...(r.run && offered(r.run) && !r.ignored ? [{ label: r.run.label, icon: 'check' as const, busy: running === r.id, press: () => run(r) }] : []),
  ]
  // The page behind a row that is open: a check's, a computer's projects, or the list of what is fine.
  const [behind, setBehind] = useState<string | null>(null)
  const [within, setWithin] = useState<string | null>(null)
  const checkPage = (id: string | null, back: () => void) => {
    const moved = move?.rows.find((one) => one.id === id), r = checks.find((one) => one.id === id)
    if (moved) return <CheckPage of="discord" state={moved.state} icon={moved.icon} title={moved.title} line={moved.line} does={moved.does} onBack={back} />
    if (r?.projects) return <ProjectsPage machine={r.projects.machine} known={r.projects} onFolder={r.root && (() => setRoot(r.root!))} onNew={() => setProjects({ machine: r.projects!.machine, existing: false })} onBack={() => { back(); void check(false) }} />
    return r && (
      <CheckPage of={r.group} state={r.state} title={r.title} line={r.run?.id !== 'close-local-access' && r.line} onBack={back}
        does={[...acts(r), ...(r.state === 'done' ? [] : [{ label: 'Check now', icon: 'retry' as const, busy: checking, press: () => check(true) }])]}>
        {r.run?.id === 'close-local-access'
          ? <EveryBrowser lead={r.line} className="settings-item-note" commands={r.commands ?? []} onClosed={() => check(true)} />
          : r.commands && <Group note="On the hub's computer, run:">{r.commands.map((text) => <CommandLine key={text} text={text} />)}</Group>}
        {r === machine && mends && connect.bar}
        {r === machine && mends && connect.button && <div className="settings-actions end">{connect.button}</div>}
      </CheckPage>
    )
  }
  const online = useStore(d => d.machines.filter((m) => m.online).map((m) => m.name).join())
  /** A computer's projects: how many of the folders on it that could be ones are. */
  const projectsOn = (r: SetupHealthRow, open?: () => void) => {
    const { machine: on, connected, more, path } = r.projects!, all = connected + more, its = available?.find((m) => m.name === on), bar = all > 0 && <MeasureBar thin of="disk" part={connected / all} />
    return (
      <Item key={r.id} check={r.id} lead={<MachineFace machine={on} named />} label={named(on)} opens={open} says={open && all ? 'folders connected' : undefined}
        value={path || all ? <>{!open && bar}<span className="num">{`${connected} / ${all}`}</span></> : its?.online ? 'No answer' : awayState(its)} note={open ? bar : path && fromHome(path)}>
        {!open && acts(r).length > 0 && <div className="settings-actions"><DoesButtons of={acts(r)} /></div>}
      </Item>
    )
  }
  const compact = (r: SetupHealthRow, open: (id: string) => void) => {
    if (r === machine && r.state === 'done' && online) return <Item key={r.id} check={r.id} lead={<StateSign state="done" />} label={r.title} note={<MachineFaces of={online.split(',')} />} opens={() => open(r.id)} />
    return <CheckItem key={r.id} check={r.id} lead={<StateSign state={r.state} />} label={r.title} note={r.line} does={acts(r)} {...(r === machine && mends && { button: connect.button, foot: connect.bar })} more={!!r.commands || r.run?.id === 'close-local-access'} opens={() => open(r.id)} />
  }
  const compactMoves = (rows: NonNullable<typeof move>['rows'], open: (id: string) => void) => rows.map((r) => <CheckItem key={r.id} check={r.id} lead={<StateSign state={r.state} icon={r.icon} />} label={r.title} note={r.line} does={r.does} opens={() => open(r.id)} />)
  // The Discord comparison stays above the servers it found; what is worst comes first.
  const groups = (which: (r: SetupHealthRow) => unknown, up: boolean) => GROUPS.map((g) => {
    const rows = checks.filter((r) => r.group === g.id && which(r) && !stands(r)).sort((a, b) => Number(b.id === 'discord-servers') - Number(a.id === 'discord-servers') || ORDER[a.state] - ORDER[b.state])
    const moves = g.id === 'discord' ? (move?.rows ?? []).filter((r) => needed.has(r.id) === up) : []
    if (!rows.length && !moves.length) return null
    return (
      <Group key={g.id} title={!moves.length && rows.length === 1 && rows[0]!.title === g.title ? undefined : g.title}>
        <div className="settings-list">
          <MoveRows rows={moves} />
          {rows.map((r) => (
            <div key={r.id} className={`settings-list-row settings-health-row ${r.state}`} data-check={r.id}>
              <StateSign state={r.state} />
              <div className="settings-item-text">
                <div className="settings-label">{r.title}</div>
                {r.run?.id === 'close-local-access'
                  ? <EveryBrowser lead={r.line} className="settings-item-note" commands={r.commands ?? []} onClosed={() => check(true)} />
                  : <><div className="settings-item-note">{r.line}{r.commands && ` On the hub's computer, run:`}</div>
                    {r.commands?.map((text) => <CommandLine key={text} text={text} />)}</>}
                {r === machine && mends && connect.bar}
              </div>
              <div className="settings-actions">
                {r === machine && mends && connect.button}
                <DoesButtons of={acts(r)} />
              </div>
            </div>
          ))}
        </div>
      </Group>
    )
  })
  const notice = failed && (failed.unread
    ? <NotLoaded line retry={failed.retry} meanwhile={health ? undefined : <Outlines of={roomy ? 'health' : 'health line'} label="Checking setup and health" />}>{failed.text}</NotLoaded>
    : <FormError retry={() => void failed.retry()}>{failed.text}</FormError>)
  const checkNow = (
    <button className="button" disabled={checking} onClick={() => check(true)}>
      <Waits on={checking && !!health} failed={!!failed}>Check now</Waits>
    </button>
  )
  const dialogs = (
    <>
      {connect?.question}
      {theirs?.question}
      {!theirs && bring?.sheet}
      {root && <ProjectsRootDialog {...root} onClose={() => (setRoot(null), check(false))} />}
      {/* Closed: read again, so the row says what changed. */}
      {projects && <ProjectDialogs machine={projects.machine} existing={projects.existing} onClose={() => (setProjects(null), check(false))} />}
    </>
  )
  const theirProjects = checks.filter(stands)
  if (!roomy) {
    const place = (r: SetupHealthRow) => ORDER[needed.get(r.id) ?? r.state] * GROUPS.length + GROUPS.findIndex((g) => g.id === r.group)
    const others = checks.filter((r) => !stands(r)).sort((a, b) => place(a) - place(b)), moves = move?.rows ?? []
    const needs = others.filter((r) => !r.ignored && needed.has(r.id)), quiet = others.filter((r) => r.ignored || !needed.has(r.id))
    const up = moves.filter((r) => needed.has(r.id)), calm = moves.filter((r) => !needed.has(r.id))
    return (
      <Page title="Setup and health">
        {(health || notice) && <Group>
          {health && <Item state={open ? undefined : 'done'} label={summary.replace(/\.$/, '')} note={`Checked ${relative(health.checked_at)}`}>{checkNow}</Item>}
          {notice}
        </Group>}
        {!health && checking && <Outlines of="health line" label="Checking setup and health" />}
        {health && needs.length + up.length > 0 && <Group>{compactMoves(up, setBehind)}{needs.map((r) => compact(r, setBehind))}</Group>}
        {health && theirProjects.length > 0 && <Group title="Projects">{theirProjects.map((r) => projectsOn(r, () => setBehind(r.id)))}</Group>}
        {(health || !checking) && (
          <Group>
            <TalkRow />
            <VoiceNotesRow />
            <ExtrasRow />
            {fine + hidden > 0 && <Item check="fine" lead={<StateSign state="done" />} label={rest} opens={() => setBehind('fine')} />}
          </Group>
        )}
        {behind === 'fine' ? (
          <Behind title="Fine" onBack={() => setBehind(null)}>
            {GROUPS.map((g) => {
              const rows = quiet.filter((r) => r.group === g.id), its = g.id === 'discord' ? calm : []
              return rows.length + its.length > 0 && <Group key={g.id} title={!its.length && rows.length === 1 && rows[0]!.title === g.title ? undefined : g.title}>{compactMoves(its, setWithin)}{rows.map((r) => compact(r, setWithin))}</Group>
            })}
            {checkPage(within, () => setWithin(null))}
          </Behind>
        ) : checkPage(behind, () => setBehind(null))}
        {dialogs}
      </Page>
    )
  }
  return (
    <Page title="Setup and health">
      <Group
        note={health ? <>{!open && <StateSign state="done" size={16} />}{summary} Checked {relative(health.checked_at)}.</> : summary}
        action={checkNow}
      >
        {notice}
      </Group>
      {!health && checking && <Outlines of="health" label="Checking setup and health" />}
      {health && groups((r) => !r.ignored && needed.has(r.id), true)}
      {health && theirProjects.length > 0 && <Group title="Projects">{theirProjects.map((r) => projectsOn(r))}</Group>}
      <ExtrasGroup shown={!!health} />
      {health && fine + hidden > 0 && (
        <Group>
          <button type="button" className="settings-health-rest" aria-expanded={showAll} aria-controls="settings-health-rest" onClick={() => setShowAll(!showAll)}>
            <Icon name="down" size={18} />
            {fine > 0 && <StateSign state="done" size={16} />}
            {rest}
          </button>
          <Fold open={showAll} id="settings-health-rest">{groups((r) => r.ignored || !needed.has(r.id), false)}</Fold>
        </Group>
      )}
      {/* What stands under the checks comes with them: their number is not known before, and they pushed it down. */}
      {(health || !checking) && <><TalkSetup /><VoiceNotesGroup /></>}
      {dialogs}
    </Page>
  )
}

/** One check in a line. What he can do about it stands at its right where that is one thing and the words fit beside it; else its page
 *  has them all, and the line their first sentence. */
function CheckItem({ does, button, more, opens, note, ...row }: { lead: ReactNode; label: string; note: string; check: string; does: Does[]; /** One that is made elsewhere, with its bar at the foot. */ button?: ReactNode; foot?: ReactNode; /** Its page has more than the words and what can be done. */ more?: boolean; opens: () => void }) {
  const own = useRef<HTMLElement>(null)
  const things = does.length + Number(!!button), said = `${things} ${note}`
  // What did not fit: other words are measured anew.
  const [cutOff, setCutOff] = useState(''), cut = cutOff === said
  useLayoutEffect(() => {
    const words = own.current?.querySelector('.settings-item-note')
    if (words && words.scrollWidth > words.clientWidth + 1) setCutOff(said)
  }, [said])
  return cut || more || things > 1
    ? <Item {...row} note={/^.+?[.!?](?= )/.exec(note)?.[0] ?? note} opens={opens} />
    : <Item {...row} note={note} own={own} line>{things > 0 && (button || <DoesButtons of={does} />)}</Item>
}

/** The page behind it. */
function CheckPage({ of, state, icon, title, line, does, onBack, children }: { /** The part of the setup it belongs to: what its page is called. */ of: SetupHealthRow['group']; state: SetupHealthRow['state']; icon?: IconName; title: string; line: ReactNode; does: Does[]; onBack: () => void; children?: ReactNode }) {
  return (
    <Behind title={GROUPS.find((g) => g.id === of)!.title} onBack={onBack}>
      <Thing picture={<span className="settings-thing-sign"><StateSign state={state} icon={icon} size={34} /></span>} name={title}>{line}</Thing>
      {children}
      <DoesActs of={does} />
    </Behind>
  )
}
