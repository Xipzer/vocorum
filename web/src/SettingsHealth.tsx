// Settings, Setup and health: for the hub's owner, what is set up, what is not yet and what went
// wrong, in plain words, from the hub's own checks (src/setup-health.ts). Rows that need him come
// first in each group. A row whose fix is a page of the app's own has its button; "Check my servers"
// sends him to Discord to read his server list, and Discord sends him back to /settings/setup;
// "Bring over" starts the import of a server the hub computer's bot is in. A computer that is no
// machine, or a server he does not want, can be ignored; ignored rows are counted at the end. A
// machine's projects row opens New project or Add existing folders there (NewProject.tsx).

import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type SetupHealth, type SetupHealthRow } from './api.ts'
import { Icon } from './icons.tsx'
import { writeEntry } from './layers.ts'
import { native } from './native.ts'
import { ProjectDialogs } from './NewProject.tsx'
import { store } from './store.ts'
import { ago, Group, Page } from './SettingsKit.tsx'

const GROUPS: Array<{ id: SetupHealthRow['group']; title: string }> = [
  { id: 'discord', title: 'Discord' },
  { id: 'machines', title: 'Machines' },
  { id: 'security', title: 'Security' },
  { id: 'hub', title: 'Hub' },
]
const MARK = { done: 'tick', todo: 'warn', problem: 'error' } as const
const ORDER = { problem: 0, todo: 1, done: 2 }
// After he comes back from Discord's sign-in, read again this long after each read that found nothing new
// (at 3 and 10 seconds) before saying nothing came back.
const AGAIN_MS = [3_000, 7_000]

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

export function SetupHealthPage({ onOpen }: { onOpen: (section: string) => void }) {
  const [health, setHealth] = useState<SetupHealth | null>(null)
  const latest = useRef<SetupHealth | null>(null)
  const [checking, setChecking] = useState(false)
  const [failed, setFailed] = useState<{ text: string; retry: () => void } | null>(null)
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
      window.open(url, '_blank', 'noopener')
    }, () => setFailed({ text: "Couldn't open Discord's sign-in.", retry: servers }))
  }, [])
  const check = useCallback((fresh: boolean, returning = false) => {
    setChecking(true)
    setFailed(null)
    const viewer = store.viewerGuard()
    api.setupHealth(fresh).then((next) => {
      if (!viewer()) return
      latest.current = next
      setHealth(next)
      // A machine can finish assigning #general after it first comes online.
      // Check now should pick that up even if its capabilities haven't changed.
      const state = store.data.state
      if (fresh && state?.hub_owner && !state.general_agent && next.rows.some(r => r.run?.id === 'project-new' || r.run?.id === 'project-folders')) {
        void store.loadState().catch(() => {})
      }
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
      setFailed({ text: "Discord's sign-in didn't come back to the hub. Open it from a browser that trusts your hub.", retry: servers })
    }, () => setFailed({ text: "Couldn't check the hub.", retry: () => check(true) })).finally(() => setChecking(false))
  }, [servers])
  const [running, setRunning] = useState<string | null>(null)
  const [projects, setProjects] = useState<{ machine: string; existing: boolean } | null>(null)
  const run = (row: SetupHealthRow) => {
    const action = row.run
    if (!action) return
    if (action.id === 'discord-servers-check') return servers()
    if (action.id === 'project-new' || action.id === 'project-folders') return setProjects({ machine: action.machine, existing: action.id === 'project-folders' })
    setRunning(row.id)
    setFailed(null)
    if (action.id === 'discord-account-confirm') return void api.confirmDiscordAccount(action.account).then(() => check(false), () => setFailed({ text: "Couldn't confirm your Discord account. Read your server list again on this device, then confirm.", retry: servers })).finally(() => setRunning(null))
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
  const [showHidden, setShowHidden] = useState(false)
  const ignore = (row: SetupHealthRow, ignored: boolean) => {
    setFailed(null)
    api.ignoreHealthRow(row.id, ignored).then(() => check(false), () => setFailed({ text: ignored ? `Couldn't hide ${row.title}.` : `Couldn't show ${row.title} again.`, retry: () => ignore(row, ignored) }))
  }
  const hidden = health?.rows.filter((r) => r.ignored).length ?? 0
  const open = health?.rows.filter((r) => r.state !== 'done' && !r.ignored).length ?? 0
  const summary = !health ? (checking ? 'Checking…' : '') : open ? `${open} ${open === 1 ? 'thing needs' : 'things need'} you.` : 'All set.'
  return (
    <Page title="Setup and health">
      <Group
        note={health ? `${summary} Checked ${ago(health.checked_at)}.` : summary}
        action={
          <button className="button small" disabled={checking} onClick={() => check(true)}>
            {checking && health ? 'Checking…' : 'Check now'}
          </button>
        }
      />
      {failed && (
        <div className="settings-health-error" role="alert">
          <span>{failed.text}</span>
          <button className="button small" onClick={failed.retry}>
            Retry
          </button>
        </div>
      )}
      {health &&
        GROUPS.map((g) => {
          // Rows that need him first; the Discord comparison stays above the servers it found.
          const rows = health.rows.filter((r) => r.group === g.id && (showHidden || !r.ignored)).sort((a, b) => Number(b.id === 'discord-servers') - Number(a.id === 'discord-servers') || ORDER[a.state] - ORDER[b.state])
          if (!rows.length) return null
          return (
            <Group key={g.id} title={g.title}>
              <div className="settings-list">
                {rows.map((r) => (
                  <div key={r.id} className={`settings-list-row settings-health-row ${r.state}`} data-check={r.id}>
                    <Icon name={MARK[r.state]} size={20} />
                    <div className="settings-item-text">
                      <div className="settings-label">{r.title}</div>
                      <div className="settings-item-note">{r.line}</div>
                    </div>
                    {r.open && (
                      <button className="button small" onClick={() => onOpen(r.open!.section)}>
                        {r.open.label}
                      </button>
                    )}
                    {r.ignorable && (
                      <button className="button small" onClick={() => ignore(r, !r.ignored)}>
                        {r.ignored ? 'Show again' : 'Ignore'}
                      </button>
                    )}
                    {r.alt && (
                      <button className="button small" onClick={servers}>
                        {r.alt.label}
                      </button>
                    )}
                    {r.run && !r.ignored && (
                      <button className="button small" disabled={running === r.id} onClick={() => run(r)}>
                        {r.run.label}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </Group>
          )
        })}
      {hidden > 0 && (
        <button className="settings-health-hidden" onClick={() => setShowHidden(!showHidden)}>
          {showHidden ? 'Hide ignored' : `${hidden} ignored · Show`}
        </button>
      )}
      {/* Closed: read again, so the row says what changed. */}
      {projects && <ProjectDialogs machine={projects.machine} existing={projects.existing} onClose={() => (setProjects(null), check(false))} />}
    </Page>
  )
}
