// Rails from #general to projects: New project on a machine (a name, the folder it makes under that
// machine's projects folder, Create, then its channel opens) and Add existing folders (the machine's
// project-like folders not yet connected, one click each; moving into the projects folder is only
// offered). The machine does the work (git init, kimaki project add): the hub's
// /client/machines/:machine/projects. Opened from a machine's category "+" and from #general.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, ApiError, type MachineProjects, type ProjectFolder, type ProjectMachine } from './api.ts'
import { PageWaits } from './LoadingRows.tsx'
import { useTyped } from './kept.ts'
import { Dialog } from './Dialog.tsx'
import { goTo } from './layers.ts'
import { MachineFace } from './MachineFace.tsx'
import { MeasureBar } from './Measure.tsx'
import { PressButton } from './PressButton.tsx'
import { Act, Behind, Group, Item, Thing, ThingSign } from './SettingsKit.tsx'
import { fromHome } from './text.ts'
import { CreateChannelDialog } from './CreateChannel.tsx'
import { plansAgents } from './home-machine.ts'
import { failureText } from './failure.ts'
import { awayLine } from './computer-away.ts'
import { grantOf, machineName, machineNamed, store, useGrant, useStore } from './store.ts'
import { FormError } from './ErrorNote.tsx'
import { WaitLine, Waits } from './WaitRing.tsx'
import { projectFolder } from '../../src/project-slug.ts'
import { inSentence } from './direction.ts'
import { AS_TYPED } from './keyboard-asks.ts'

// The hub's refusals in his words.
function why(error: unknown, on: string, name: string) {
  const machine = machineName(on)
  const status = error instanceof ApiError ? error.status : 0
  const said = status === 400 || status === 409 ? (error as ApiError).message : ''
  // Kimaki was asked and failed: only it knows why.
  if (/^Kimaki /.test(said)) return `${machine} could not add it. ${said}`
  if (status === 400) return name ? 'Use letters, numbers and dashes for the name.' : `That folder is not on ${machine} any more.`
  if (status === 409 && name) return `There is already a project called ${inSentence(name)} on ${machine}.`
  if (/ is inside another /.test(said)) return 'That folder is inside another project. Connect it where it is.'
  if (/^A folder named /.test(said)) return 'That name is taken in the projects folder. Connect it where it is.'
  if (status === 409) return `${machine} could not add that folder.`
  if (status === 503) return `${awayLine(on)}. Start it, then try again.`
  if (status === 504) return `${machine} did not answer. Try again.`
  return `Couldn't reach ${machine}. Try again.`
}

const changedComputer = 'The original computer can no longer be verified. Check its project channels before creating another project.'

function selectedMachine(machine: string): ProjectMachine | null {
  const { state, machines } = store.data
  const row = machines.find(m => m.name === machine)
  if (!row) return null
  const registration = row.registration_id
  if (state?.features?.includes('project-registration')) {
    return typeof registration === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(registration) ? { machine, registration } : null
  }
  return registration === undefined ? { machine, registration } : null
}

// Pin the selection across both dialogs. A listed computer can go offline
// and reconnect. Once its registration changes the old form stays retired.
function useProjectMachine(machine: string) {
  const [target] = useState(() => selectedMachine(machine))
  const [viewer] = useState(() => store.viewerGuard())
  const [changed, setChanged] = useState(!target)
  const open = useRef(true)
  const retire = useCallback(() => {
    open.current = false
    setChanged(true)
  }, [])
  const refused = useCallback((error: unknown) => {
    if (!(error instanceof ApiError && error.reason === 'registration-changed')) return false
    if (open.current) retire()
    return true
  }, [retire])
  useLayoutEffect(() => {
    open.current = true
    const bot = store.data.state?.machine_bots?.[machine]?.discord_user_id
    let listed = store.data.state?.machines.includes(machine)
    const stop = store.subscribe(() => {
      if (!open.current) return
      const { state, sessionsRead, machines } = store.data
      const present = state?.machines.includes(machine)
      const latest = sessionsRead || machines.length ? selectedMachine(machine) : target
      if (!viewer() || !state?.hub_owner || (listed && !present) ||
          !latest || latest.registration !== target?.registration ||
          state.machine_bots?.[machine]?.discord_user_id !== bot) retire()
      listed = present
    })
    return () => { open.current = false; stop() }
  }, [machine, target, retire, viewer])
  const current = useCallback(() => open.current && viewer(), [viewer])
  const available = useStore(d => d.state?.hub_owner && !d.pendingAccess && d.sessionsRead)
  return { target: changed ? null : target, whose: target?.registration ?? '', current, available, refused }
}

type Selection = ReturnType<typeof useProjectMachine>

function useProjects({ target, current, refused }: Selection, scan = false) {
  const [list, setList] = useState<MachineProjects | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!target) return
    let live = true
    let timer = 0
    const read = async (tries: number) => {
      if (!current()) return
      try {
        const next = await api.machineProjects(target)
        if (!live || !current()) return
        setList(next)
        if (scan && next.candidates === null) {
          if (tries < 15) timer = window.setTimeout(() => read(tries + 1), 2000)
          else setFailed(`${target.machine} is still looking for folders.`)
        }
      } catch (e) {
        if (live && current() && !refused(e)) setFailed(why(e, target.machine, ''))
      }
    }
    void read(0)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [target, current, refused, scan, attempt])
  const retry = () => {
    setFailed(null)
    setAttempt(n => n + 1)
  }
  return { list, failed, retry }
}

// The list identifies folders, not create attempts. Never infer success from a
// name or repeat an uncertain write. Offer the exact folder for inspection.
function inside(root: string, slug: string) {
  const separator = root.includes('\\') && !root.includes('/') ? '\\' : '/'
  return `${root.endsWith(separator) ? root : root + separator}${slug}`
}

type Unconfirmed = { directory: string | null; channel?: string; grant?: string; reason: string }

// A later grant cannot validate a result obtained under the previous one.
function canOpen(d: typeof store.data, channel: string, grant: string | undefined) {
  return !d.pendingAccess && grantOf(d) === grant && d.state?.hub_owner &&
    d.state.channels.some(c => c.type === 0 && c.id === channel)
}

type ProjectProps = { machine: string; selection: Selection; onClose: () => void }

function NewProjectDialog({ machine, selection, onClose, onExisting }: ProjectProps & { onExisting: () => void }) {
  const { target, whose, current, available, refused } = selection
  const { list, failed, retry } = useProjects(selection)
  const [name, setName, done, sent] = useTyped(`new-project:${machine}:${whose}`, '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<Unconfirmed | null>(null)
  const visible = useStore(d => target && available && pending?.channel && current() &&
    canOpen(d, pending.channel, pending.grant) ? pending.channel : null)
  const slug = projectFolder(name)
  const directory = list?.root ? inside(list.root.path, slug || '…') : null
  const recoverable = !!target?.registration && !!pending?.directory
  const ready = slug.length > 0 && !busy && available && !!list && (!pending || recoverable)
  const check = async (attempt: Unconfirmed) => {
    setPending({ ...attempt, channel: undefined })
    if (!attempt.directory || !target?.registration) {
      setBusy(false)
      return
    }
    setBusy(true)
    const grant = grantOf(store.data)
    const next = await api.machineProjects(target).catch(error => { refused(error); return null })
    if (!current()) return
    const matches = Array.isArray(next?.projects) ? next.projects.filter(p => p?.directory === attempt.directory) : []
    const channel = matches.length === 1 ? matches[0]!.channel_id : undefined
    setPending({ ...attempt, grant, channel: channel && canOpen(store.data, channel, grant) ? channel : undefined })
    setBusy(false)
  }
  const create = (close: () => void) => {
    if (!target || !current() || !ready || !store.data.sessionsRead || store.data.pendingAccess || !store.data.state?.hub_owner) return
    if (pending) {
      if (!visible) return void check(pending)
      if (!canOpen(store.data, visible, pending.grant)) return
      close()
      goTo(`#/c/${visible}`)
      return
    }
    setBusy(true)
    setError(null)
    const grant = grantOf(store.data)
    const accessChanged = () => {
      if (grant === grantOf(store.data) && !store.data.pendingAccess && store.data.state?.hub_owner) return false
      setPending({ directory, reason: 'Access changed while creating the project.' })
      setBusy(false)
      return true
    }
    sent()
    api.createProject(target, name.trim()).then(
      result => {
        if (!current() || accessChanged()) return
        if (!/^\d{1,20}$/.test(result?.channel_id)) return check({ directory, reason: 'The hub did not confirm the project.' })
        if (!canOpen(store.data, result.channel_id, grant)) {
          setPending({ directory, reason: 'The project channel is not visible yet.' })
          setBusy(false)
          return
        }
        close()
        goTo(`#/c/${result.channel_id}`)
      },
      (e) => {
        if (!current() || refused(e)) return
        // A 503 means the machine was unavailable before dispatch. A timeout
        // or a dropped response can follow a completed create.
        const status = e instanceof ApiError ? e.status : 0
        if (!status || status === 408 || (status >= 500 && status !== 503)) {
          if (accessChanged()) return
          return check({ directory, reason: status === 504 ? `${machineName(machine)} did not answer.` : 'The hub did not confirm the project.' })
        }
        // Not made for sure: it is his to change.
        setName(name)
        setError(why(e, machine, slug))
        setBusy(false)
      },
    )
  }
  const action = pending
    ? visible ? 'Open project' : 'Check again'
    : 'Create project'
  return (
    <Dialog
      title="New project"
      sub={`on ${machineName(machine)}`}
      className="new-project"
      onClose={(away) => { if (!away) done(); onClose() }}
      onSubmit={create}
      footer={(close) => (
        <>
          <button type="button" className="button" onClick={close}>
            Cancel
          </button>
          {target && failed && <button type="button" className="button" disabled={!available} onClick={retry}>Check again</button>}
          {target && !failed && (!pending || recoverable) && (
            <button type="submit" className="button success" disabled={!ready}><Waits on={busy} failed={!visible}>{action}</Waits></button>
          )}
        </>
      )}
    >
      <label className="field">
        <span className="field-label">Project name</span>
        <input dir="auto" {...AS_TYPED} enterKeyHint="done" value={name} maxLength={64} autoFocus placeholder="my-project" readOnly={!target || busy || !!pending} onChange={(e) => setName(e.target.value)} />
      </label>
      <p className="new-project-where">
        {pending ? (
          pending.directory && <code className="new-project-folder">{pending.directory}</code>
        ) : directory ? (
          <>
            Its folder: <code className="new-project-folder">{directory}</code>. It gets its own channel, where its agent works.
          </>
        ) : (
          'It gets its own folder and its own channel, where its agent works.'
        )}
      </p>
      {!target && <p className="new-project-where" role="alert">{changedComputer}</p>}
      {target && <FormError>{failed || error}</FormError>}
      {target && !target.registration && !pending && (
        <p className="new-project-where">This hub identifies computers by name only. Check the computer before creating a project.</p>
      )}
      {target && pending && (busy || visible ? (
        <p className="new-project-where" role="status">{busy ? 'Checking the project list' : 'This folder has a project channel.'}</p>
      ) : (
        <p className="new-project-where" role="alert">
          {pending.reason} {!target.registration
            ? 'This hub cannot verify the original computer. Check its channels before creating another project.'
            : pending.directory
            ? 'It may already exist. Check again before creating another project.'
            : 'There was no folder preview to check. Look for the channel before creating another project.'}
        </p>
      ))}
      {target && !pending && (
        <button type="button" className="link-button" disabled={busy || !available} onClick={onExisting}>
          Add a folder that's already there
        </button>
      )}
    </Dialog>
  )
}

/** The folders on a computer that look like projects and are none here yet, and what adds one. */
function useFolders({ machine, selection }: Pick<ProjectProps, 'machine' | 'selection'>) {
  const { target, current, available, refused } = selection
  const { list, failed, retry } = useProjects(selection, true)
  const [done, setDone] = useState<Record<string, { channel: string; grant: string }>>({})
  const grant = useGrant()
  const [busy, setBusy] = useState<string | null>(null)
  const [moving, setMoving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const root = list?.root?.path
  const connect = (folder: ProjectFolder, move: boolean) => {
    if (!target || !current() || !available || store.data.pendingAccess || !store.data.state?.hub_owner) return
    setBusy(folder.path)
    setMoving(move)
    setError(null)
    return api.connectFolder(target, folder.path, move).then(
      ({ channel_id }) => {
        if (current()) setDone(d => ({ ...d, [folder.path]: { channel: channel_id, grant } }))
      },
      async (e) => {
        if (!current() || refused(e)) return
        // It may be connected all the same: by an answer that was lost, or from somewhere else.
        const status = e instanceof ApiError ? e.status : 0
        if (status !== 400 && status !== 503) {
          const asked = grantOf(store.data)
          const directory = move && root ? inside(root, folder.name) : folder.path
          const next = await api.machineProjects(target).catch((error) => { refused(error); return null })
          if (!current()) return
          const channel = next?.projects.find(p => p.directory === directory)?.channel_id
          if (channel) return setDone(d => ({ ...d, [folder.path]: { channel, grant: asked } }))
        }
        setError(why(e, machine, ''))
      },
    ).finally(() => setBusy(null))
  }
  return { list, failed, retry, folders: target && available ? list?.candidates ?? [] : [], root, done, busy, moving, error, connect }
}

function ExistingFoldersDialog({ machine, selection, onClose }: ProjectProps) {
  const { target, current, available } = selection
  const { list, failed, retry, folders, root, done, busy, moving, error, connect } = useFolders({ machine, selection })
  const connected = ({ channel, grant }: { channel: string; grant: string }) => {
    if (!canOpen(store.data, channel, grant)) return <span>Check the project channels.</span>
    return <button type="button" className="button" onClick={() => {
      if (!current() || !canOpen(store.data, channel, grant)) return
      onClose()
      goTo(`#/c/${channel}`)
    }}>Open</button>
  }
  return (
    <Dialog title="Add existing folders" sub={`on ${machineName(machine)}`} className="new-project" onClose={onClose} footer={(close) => (
      <>
        {target && failed && <button type="button" className="button" disabled={!available} onClick={retry}>Check again</button>}
        <button type="button" className="button" onClick={close}>Done</button>
      </>
    )}>
      {!target && <p className="new-project-where" role="alert">{changedComputer}</p>}
      {target && <FormError>{failed}</FormError>}
      {target && !failed && (!list || list.candidates === null) && <PageWaits label={`Looking for folders on ${machineName(machine)}`} />}
      {target && available && list?.candidates && !folders.length && <p className="new-project-where">No other project folders on {machineName(machine)}.</p>}
      {folders.length > 0 && (
        <div className="db-card">
          {folders.map((folder) => (
            <div key={folder.path} className="project-folder">
              <div className="project-folder-text">
                <b dir="auto">{folder.name}</b>
                <code>{folder.path}</code>
              </div>
              <div className="project-folder-actions">
                {done[folder.path] ? connected(done[folder.path]!) : (
                  <>
                    <button type="button" className="button success" disabled={busy !== null} onClick={() => connect(folder, false)}>
                      <Waits on={busy === folder.path && !moving} failed={!!error}>Connect</Waits>
                    </button>
                    {!folder.under_root && root && (
                      <button type="button" className="button" disabled={busy !== null} onClick={() => connect(folder, true)}>
                        <Waits on={busy === folder.path && moving} failed={!!error}>{`Move into ${root}`}</Waits>
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      <FormError>{error}</FormError>
    </Dialog>
  )
}

/** The page behind a computer's row in Setup and health: where its projects are, and the folders on it that could be ones. `known`: what
 *  the check said, until the computer itself has. */
export function ProjectsPage({ machine, known, onFolder, onNew, onBack }: { machine: string; known: { path: string | null; connected: number; more: number }; /** Its projects folder can be changed from here. */ onFolder?: () => void; onNew?: () => void; onBack: () => void }) {
  const selection = useProjectMachine(machine)
  const { target, current, available } = selection
  const { list, failed, retry, folders, root, done, busy, error, connect } = useFolders({ machine, selection })
  const [picked, setPicked] = useState<ProjectFolder | null>(null)
  const path = root ?? known.path, on = list?.projects.length ?? known.connected, all = on + (list?.candidates ? folders.length : known.more)
  const open = ({ channel, grant }: { channel: string; grant: string }) => {
    if (!current() || !canOpen(store.data, channel, grant)) return
    onBack()
    goTo(`#/c/${channel}`)
  }
  return (
    <Behind title="Projects" onBack={onBack}>
      <Thing picture={<MachineFace machine={machine} named />} name={machineName(machine)} />
      <Group>
        <Item label="Connected" value={<span className="num">{`${on} / ${all}`}</span>} note={<MeasureBar thin of="share" part={all ? on / all : null} />} />
        {path && <Item label="Folder" value={fromHome(path)} opens={onFolder} />}
      </Group>
      {onNew && <Group><Act icon="plus" onPress={onNew}>New project</Act></Group>}
      {!target && <p className="settings-note" role="alert">{changedComputer}</p>}
      {target && failed && <FormError retry={retry}>{failed}</FormError>}
      <FormError>{error}</FormError>
      {target && available && !failed && (!list || list.candidates === null) && <PageWaits label={`Looking for folders on ${machineName(machine)}`} />}
      {folders.length > 0 && (
        <Group title={`${folders.length} more ${folders.length === 1 ? 'folder' : 'folders'}`}>
          {folders.map((folder) => {
            const its = done[folder.path]
            // Outside that folder there are two ways, so they stand behind it.
            return folder.under_root || !root || its
              ? <Item key={folder.path} label={folder.name}><PressButton className="button" busy={busy !== null} onPress={() => (its ? open(its) : connect(folder, false))}>{its ? 'Open' : 'Add'}</PressButton></Item>
              : <Item key={folder.path} label={folder.name} note={fromHome(folder.path)} opens={() => setPicked(folder)} />
          })}
        </Group>
      )}
      {picked && root && (
        <Behind title="Folder" onBack={() => setPicked(null)}>
          <Thing picture={<ThingSign name="folder" />} name={picked.name}>{fromHome(picked.path)}</Thing>
          <Group>
            <Act icon="plus" onPress={async () => { await connect(picked, false); setPicked(null) }}>Add it where it is</Act>
            <Act icon="forward" onPress={async () => { await connect(picked, true); setPicked(null) }}>{`Move it into ${fromHome(root)}`}</Act>
          </Group>
        </Behind>
      )}
    </Behind>
  )
}

/** Where a computer's new projects go, from now on; what is there stays. */
export function ProjectsRootDialog({ machine, path, onClose }: { machine: string; path: string; onClose: () => void }) {
  const [folder, setFolder] = useState(path)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const name = machineName(machine)
  const save = (close: () => void) => {
    if (busy || !folder.trim()) return
    if (folder.trim() === path) return close()
    setBusy(true)
    setError(null)
    api.setProjectsRoot(machine, folder.trim()).then(close, (e) => {
      const reason = e instanceof ApiError ? e.reason : undefined
      setError(reason === 'offline' ? `${awayLine(machine)}.` : reason === 'no-answer' ? `${name} did not answer.` : e instanceof ApiError && (e.status === 400 || e.status === 409) ? `${name} can’t use that folder.` : failureText(e, 'The folder was not changed.'))
      setBusy(false)
    })
  }
  return (
    <Dialog title="Projects folder" sub={`on ${name}`} onClose={onClose} onSubmit={save} footer={(close) => (
      <>
        <button type="button" className="button" onClick={close}>Cancel</button>
        <button type="submit" className="button success" disabled={busy || !folder.trim()}><Waits on={busy} failed={!!error}>Save</Waits></button>
      </>
    )}>
      <label className="field">
        <span className="field-label">New projects go in</span>
        <input {...AS_TYPED} dir="auto" value={folder} autoFocus maxLength={1024} readOnly={busy} onChange={(e) => setFolder(e.target.value)} />
      </label>
      <FormError>{error}</FormError>
    </Dialog>
  )
}

// One of the two at a time, for one machine: New project, or the folders already there.
export function ProjectDialogs({ machine, guildId, existing: first = false, onClose }: { machine: string; /** The server it is for, where it was opened from one. */ guildId?: string; existing?: boolean; onClose: () => void }) {
  // Where the hub makes the channel with its agent, a new project is a new channel in that computer's category.
  const [place] = useState(() => {
    const { state, machines } = store.data
    const row = machines.find((m) => m.name === machine)
    if (first || !state || !plansAgents(state, row)) return null
    if (guildId) return { guildId }
    const its = state.channels.filter((c) => c.type === 4 && row!.agent_guilds!.includes(c.guild_id ?? state.guild.id) && machineNamed(state, c.name ?? '') === machine)
    const parent = its.find((c) => (c.guild_id ?? state.guild.id) === state.guild.id) ?? its[0]
    return { guildId: parent?.guild_id ?? (parent || row!.agent_guilds!.includes(state.guild.id) ? state.guild.id : row!.agent_guilds![0]!), parent }
  })
  return place ? <CreateChannelDialog {...place} machine={machine} onClose={onClose} /> : <OlderProjectDialogs machine={machine} first={first} onClose={onClose} />
}

function OlderProjectDialogs({ machine, first, onClose }: { machine: string; first: boolean; onClose: () => void }) {
  const selection = useProjectMachine(machine)
  const [existing, setExisting] = useState(first)
  const props = { machine, selection, onClose }
  return existing ? <ExistingFoldersDialog {...props} /> : <NewProjectDialog {...props} onExisting={() => setExisting(true)} />
}
