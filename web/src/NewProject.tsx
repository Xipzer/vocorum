// Rails from #general to projects: New project on a machine (a name, the folder it makes under that
// machine's projects folder, Create, then its channel opens) and Add existing folders (the machine's
// project-like folders not yet connected, one click each; moving into the projects folder is only
// offered). The machine does the work (git init, kimaki project add): the hub's
// /client/machines/:machine/projects. Opened from a machine's category "+" and from #general.

import { useEffect, useRef, useState } from 'react'
import { api, ApiError, type MachineProjects, type ProjectFolder } from './api.ts'
import { Dialog } from './Dialog.tsx'
import { goTo } from './layers.ts'
import { store, useStore } from './store.ts'
import { projectSlug } from '../../src/project-slug.ts'

// The hub's refusals in his words.
function why(error: unknown, machine: string, name: string) {
  const status = error instanceof ApiError ? error.status : 0
  if (status === 400) return 'Use letters, numbers and dashes for the name.'
  if (status === 409) return name ? `There is already a project called ${name} on ${machine}.` : 'That folder is inside another project, so it can only be connected where it is.'
  if (status === 503) return `${machine} is offline. Start it, then try again.`
  if (status === 504) return `${machine} did not answer. Try again.`
  return `Couldn't reach ${machine}. Try again.`
}

// The machine's projects folder and its folders, read once each time a dialog opens; while the
// machine is still looking for folders (candidates null), read again shortly.
function useProjects(machine: string) {
  const [list, setList] = useState<MachineProjects | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    let timer = 0
    const read = (tries: number) => api.machineProjects(machine).then((next) => {
      if (!live) return
      setList(next)
      if (next.candidates === null && tries < 15) timer = window.setTimeout(() => read(tries + 1), 2000)
    }, (e) => live && setFailed(why(e, machine, '')))
    void read(0)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [machine])
  return { list, failed }
}

// The list identifies folders, not create attempts. Never infer success from a
// name or repeat an uncertain write. Offer the exact folder for inspection.
function folder(root: string, slug: string) {
  const separator = root.includes('\\') && !root.includes('/') ? '\\' : '/'
  return `${root.endsWith(separator) ? root : root + separator}${slug}`
}

type Unconfirmed = { directory: string | null; channel?: string; reason: string }

export function NewProjectDialog({ machine, onClose, onExisting }: { machine: string; onClose: () => void; onExisting: () => void }) {
  const { list } = useProjects(machine)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<Unconfirmed | null>(null)
  const [viewer] = useState(() => store.viewerGuard())
  const visible = useStore(d => pending?.channel && viewer() && !d.pendingAccess && d.state?.hub_owner &&
    d.state.channels.some(c => c.type === 0 && c.id === pending.channel) ? pending.channel : null)
  const open = useRef(true)
  useEffect(() => () => void (open.current = false), [])
  const slug = projectSlug(name)
  const directory = list?.root ? folder(list.root.path, slug || '…') : null
  const ready = slug.length > 0 && !busy && viewer() && (!pending || !!pending.directory)
  const check = async (attempt: Unconfirmed) => {
    setPending(attempt)
    if (!attempt.directory) {
      setBusy(false)
      return
    }
    setBusy(true)
    const next = await api.machineProjects(machine).catch(() => null)
    if (!open.current || !viewer()) return
    const matches = Array.isArray(next?.projects) ? next.projects.filter(p => p?.directory === attempt.directory) : []
    const channel = matches.length === 1 ? matches[0]!.channel_id : undefined
    setPending({ ...attempt, channel })
    setBusy(false)
  }
  const create = (close: () => void) => {
    if (!ready || store.data.pendingAccess || !store.data.state?.hub_owner) return
    if (pending) {
      if (!visible) return void check(pending)
      close()
      goTo(`#/c/${visible}`)
      return
    }
    setBusy(true)
    setError(null)
    api.createProject(machine, name.trim()).then(
      result => {
        if (!open.current || !viewer()) return
        if (!/^\d{1,20}$/.test(result?.channel_id)) return check({ directory, reason: 'The hub did not confirm the project.' })
        close()
        goTo(`#/c/${result.channel_id}`)
      },
      (e) => {
        if (!open.current || !viewer()) return
        // A 503 means the machine was unavailable before dispatch. A timeout
        // or a dropped response can follow a completed create.
        const status = e instanceof ApiError ? e.status : 0
        if (!status || status === 408 || (status >= 500 && status !== 503)) {
          return check({ directory, reason: status === 504 ? `${machine} did not answer.` : 'The hub did not confirm the project.' })
        }
        setError(why(e, machine, slug))
        setBusy(false)
      },
    )
  }
  const action = pending
    ? busy ? 'Checking…' : visible ? 'Open project' : 'Check again'
    : busy ? 'Creating…' : 'Create project'
  return (
    <Dialog
      title="New project"
      sub={`on ${machine}`}
      className="new-project"
      onClose={onClose}
      onSubmit={create}
      footer={(close) => (
        <>
          <button type="button" className="button medium" onClick={close}>
            Cancel
          </button>
          {(!pending || pending.directory) && (
            <button type="submit" className="button medium success" disabled={!ready}>{action}</button>
          )}
        </>
      )}
    >
      <label className="field">
        <span className="field-label">Project name</span>
        <input value={name} maxLength={64} autoFocus placeholder="my-project" readOnly={busy || !!pending} onChange={(e) => setName(e.target.value)} />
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
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {pending && (busy || visible ? (
        <p className="new-project-where" role="status">{busy ? 'Checking the project list…' : 'This folder has a project channel.'}</p>
      ) : (
        <div className="error" role="alert">
          {pending.reason} {pending.directory
            ? 'It may already exist. Check again before creating another project.'
            : 'There was no folder preview to check. Look for the channel before creating another project.'}
        </div>
      ))}
      {!pending && (
        <button type="button" className="link-button" disabled={busy} onClick={onExisting}>
          Add a folder that's already there
        </button>
      )}
    </Dialog>
  )
}

export function ExistingFoldersDialog({ machine, onClose }: { machine: string; onClose: () => void }) {
  const { list, failed } = useProjects(machine)
  const [done, setDone] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const connect = (folder: ProjectFolder, move: boolean) => {
    setBusy(folder.path)
    setError(null)
    api.connectFolder(machine, folder.path, move).then(
      ({ channel_id }) => setDone((d) => ({ ...d, [folder.path]: channel_id })),
      (e) => setError(why(e, machine, '')),
    ).finally(() => setBusy(null))
  }
  const root = list?.root?.path
  const folders = list?.candidates ?? []
  return (
    <Dialog title="Add existing folders" sub={`on ${machine}`} className="new-project" onClose={onClose} footer={(close) => <button type="button" className="button medium" onClick={close}>Done</button>}>
      {failed && <div className="error" role="alert">{failed}</div>}
      {!failed && (!list || list.candidates === null) && <p className="new-project-where" role="status">Looking for folders on {machine}…</p>}
      {list?.candidates && !folders.length && <p className="new-project-where">No other project folders on {machine}.</p>}
      {folders.map((folder) => (
        <div key={folder.path} className="project-folder">
          <div className="project-folder-text">
            <b>{folder.name}</b>
            <code>{folder.path}</code>
          </div>
          <div className="project-folder-actions">
            {done[folder.path] ? (
              <button type="button" className="button small" onClick={() => { onClose(); goTo(`#/c/${done[folder.path]}`) }}>
                Open
              </button>
            ) : (
              <>
                <button type="button" className="button small success" disabled={busy !== null} onClick={() => connect(folder, false)}>
                  Connect
                </button>
                {!folder.under_root && root && (
                  <button type="button" className="button small" disabled={busy !== null} onClick={() => connect(folder, true)}>
                    {`Move into ${root}`}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      ))}
      {error && <div className="error" role="alert">{error}</div>}
    </Dialog>
  )
}

// One of the two at a time, for one machine: New project, or the folders already there.
export function ProjectDialogs({ machine, existing: first = false, onClose }: { machine: string; existing?: boolean; onClose: () => void }) {
  const [existing, setExisting] = useState(first)
  return existing ? <ExistingFoldersDialog machine={machine} onClose={onClose} /> : <NewProjectDialog machine={machine} onClose={onClose} onExisting={() => setExisting(true)} />
}
