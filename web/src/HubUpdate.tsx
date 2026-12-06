// The hub's own updates, for its owner: an "Update available" button in the user panel,
// and "Your hub" under Settings > Updates with what changed, one button to install it
// and the choice to let the hub do that by itself. The hub does the work (src/updates.ts);
// while it restarts the app reconnects on its own, then reloads to pick up the new build.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { api, ApiError, type HubUpdate } from './api.ts'
import { Icon } from './icons.tsx'
import { changeDays, firstLines, type ChangeDay } from './changelog.ts'
import { ago, Group, Item, message, Switch } from './SettingsKit.tsx'
import { sessionActions } from './Sheet.tsx'
import { store, useStore } from './store.ts'

let current: HubUpdate | null = null
const listeners = new Set<() => void>()
const set = (next: HubUpdate | null) => {
  current = next
  for (const f of listeners) f()
}
const subscribe = (f: () => void) => {
  listeners.add(f)
  return () => void listeners.delete(f)
}
const refresh = () => api.hubUpdate().then(set, () => {})
// Sent by the hub whenever what it offers changes (store.ts passes it on).
if (typeof window !== 'undefined') window.addEventListener('vocorum-hub-update', (e) => set((e as CustomEvent<HubUpdate>).detail))
// A hub that restarted, from its own update or not, could tell nobody while it was down: ask
// again after every reconnect, and when the app comes back to the front. Only pages that
// asked before (the owner's) ask again.
if (typeof window !== 'undefined') {
  store.onEvent((type) => void (type === 'RESYNC' && current && refresh()))
  document.addEventListener('visibilitychange', () => void (document.visibilityState === 'visible' && current && refresh()))
}
// A refused install carries the hub's answer now: the page shows that, not what it had.
const refused = (e: unknown) => {
  const summary = e instanceof ApiError && e.status === 409 ? (e.body as { summary?: HubUpdate } | undefined)?.summary : undefined
  if (summary) set(summary)
  return summary
}

function useHubUpdate() {
  const owner = useStore((d) => d.state?.hub_owner === true)
  const value = useSyncExternalStore(subscribe, () => current)
  useEffect(() => {
    if (owner && !current) void refresh()
  }, [owner])
  return owner ? value : null
}

const pending = (u: HubUpdate | null) => (u?.checked?.supported && !u.checked.blocked ? u.checked.available : [])
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
// What the updater says it is doing (src/updates.ts), in its order.
const STEPS: Record<string, string> = { backup: 'Backing up the hub', download: 'Getting the new version', build: 'Installing and building', check: 'Trying it on a copy of the hub\'s data', restart: 'Restarting the hub', rollback: 'Putting the previous version back' }
const ORDER = ['backup', 'download', 'build', 'check', 'restart']
// A long wait lists the newest changes; the rest open on request.
const SHOWN = 8

export function HubUpdateBadge() {
  const update = useHubUpdate()
  if (pending(update).length === 0 || update?.run?.status === 'running') return null
  return (
    <button className="icon-button hub-update-badge" onClick={() => sessionActions.settings?.('updates')} aria-label="Update available" title="Update available">
      <Icon name="download" />
    </button>
  )
}

// A change log: a heading per day or version, its lines under it.
export function ChangeList({ days, label = "What's new" }: { days: ChangeDay[]; label?: string }) {
  const [all, setAll] = useState(false)
  const total = days.reduce((n, d) => n + d.lines.length, 0)
  const shown = all ? days : firstLines(days, SHOWN)
  return (
    <section className="changelog" aria-label={label}>
      {shown.map((d) => (
        <div key={d.key} className="changelog-day">
          <h4 className="changelog-date">{d.label}</h4>
          <ul className="changelog-lines">
            {d.lines.map((l) => (
              <li key={l.id}>{l.text}</li>
            ))}
          </ul>
        </div>
      ))}
      {total > SHOWN && (
        <button className="link-button changelog-more" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${total} changes`}
        </button>
      )}
    </section>
  )
}

export function HubUpdateGroup() {
  const update = useHubUpdate()
  const [busy, setBusy] = useState<'check' | 'install' | null>(null)
  const [error, setError] = useState<string | null>(null)
  // When Update now was clicked, and the run that was last then: its outcome is not this update's.
  const click = useRef({ at: 0, run: 0 })
  const running = busy === 'install' || update?.run?.status === 'running'
  // While the hub installs and restarts, ask until it says how it went. Requests fail for
  // the few seconds it is down; that is expected.
  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => {
      void api.hubUpdate().then((next) => {
        set(next)
        if (next.run?.status === 'running') return
        // The updater takes a moment to say it runs: until then the hub still shows the run before.
        if (busy === 'install' && (next.run?.started_at ?? 0) === click.current.run) {
          if (Date.now() - click.current.at < 60_000) return
          setError('The update did not start. Try again in a minute; if it still does not start, the hub’s update log says why.')
          return setBusy(null)
        }
        setBusy(null)
        // The new version brings a new app with it.
        if (next.run?.status === 'done') window.setTimeout(() => location.reload(), 1500)
      }, () => {})
    }, 2000)
    return () => window.clearInterval(timer)
  }, [running, busy])
  if (!update) return null
  const act = (what: 'check' | 'install', run: () => Promise<unknown>) => {
    setBusy(what)
    setError(null)
    click.current = { at: Date.now(), run: update.run?.started_at ?? 0 }
    void run().then(() => what === 'check' && setBusy(null), (e) => {
      setBusy(null)
      // Still offered after the refusal: say why. Gone: the page now says so itself.
      const now = refused(e)
      if (!now || pending(now).length) setError(message(e))
    })
  }
  const checked = update.checked
  if (checked && !checked.supported)
    return (
      <Group title="Your hub">
        <Item label="Updated by hand" note={checked.reason} />
      </Group>
    )
  const releases = pending(update)
  const waiting = checked?.supported ? checked.available.length : 0
  const run = update.run
  const failed = run?.status === 'failed' && !running ? run.error : null
  const updated = run?.status === 'done' && run.finished_at && Date.now() - run.finished_at < 86_400_000 ? run.finished_at : null
  const version = checked?.supported ? `Version ${checked.current.commit.slice(0, 7)}, from ${day(checked.current.date)}.` : ''
  const step = running ? (run?.status === 'running' ? run.step : 'backup') : null
  const label = running ? 'Updating…' : waiting ? 'Update available' : checked ? 'Up to date' : 'Not checked yet'
  const note = running
    ? `${STEPS[step!] ?? 'Updating'}. This app reconnects by itself when the hub is back.`
    : waiting
      ? `${version} ${waiting === 1 ? '1 change' : `${waiting} changes`} since.${checked?.supported && checked.blocked ? ` ${checked.blocked}` : ''}`
      : checked?.supported
        ? `${version} ${updated ? `Updated ${ago(updated)}.` : `Checked ${ago(checked.checked_at)}.`}`
        : 'The hub checks by itself.'
  return (
    <Group title="Your hub">
      <Item label={label} note={note}>
        {!running && (releases.length > 0 ? (
          <button className="button medium success" onClick={() => act('install', () => api.hubUpdateInstall())}>
            {failed ? 'Try again' : 'Update now'}
          </button>
        ) : (
          <button className="button medium" disabled={busy !== null} onClick={() => act('check', () => api.hubUpdateCheck().then(set))}>
            {busy === 'check' ? 'Checking…' : 'Check now'}
          </button>
        ))}
      </Item>
      {running && (
        <div className="update-progress" role="progressbar" aria-label={STEPS[step!] ?? 'Updating'} aria-valuemin={0} aria-valuemax={ORDER.length} aria-valuenow={Math.max(0, ORDER.indexOf(step!)) + 1}>
          <i style={{ width: `${((Math.max(0, ORDER.indexOf(step!)) + 1) / ORDER.length) * 100}%` }} />
        </div>
      )}
      {(error || failed) && <p className="settings-feedback bad" role="alert">{error ?? `The last update didn't install, so the hub went back to the version it had. ${failed}`}</p>}
      {releases.length > 0 && <ChangeList days={changeDays(releases)} />}
      <Item label="Update automatically" note="The hub installs new versions by itself when no agent is working. Off: it tells you, and you choose when.">
        <Switch label="Update the hub automatically" checked={update.mode === 'auto'} disabled={update.mode === 'off'} onChange={(on) => void api.hubUpdateMode(on ? 'auto' : 'notify').then(set, (e) => setError(message(e)))} />
      </Item>
      {update.mode === 'off' && <p className="settings-note">Update checks are off for this hub. Whoever set it up turned them off; they can turn them back on.</p>}
    </Group>
  )
}
