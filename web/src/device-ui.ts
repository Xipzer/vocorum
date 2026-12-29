import { hubNow } from './hub-clock.ts'
// Which UI a device draws, for the Updates page. Three things are kept apart: the pack a shell would
// serve its page (it names it when it connects, page or no page), the pack a page said it loaded
// (and when), and, for the app this page runs in, what its shell has activated, which is this page.
// A served pack is never shown as loaded.

// Kept apart from api.ts, which needs a browser, so the hub's node tests can check these rules.
export type DeviceUi = { commit: string; source: 'built-in' | 'bundle'; seq: number | null }
export type DeviceLoaded = { seq: number; commit: string | null; at: number }
type Device = { current: boolean; online: boolean; last_seen_at?: string | number | null; app?: { version?: string; ui?: DeviceUi | null; at: number }; loaded?: DeviceLoaded }
export type ShellUi = { running: number | null; ready: number | null; builtin: number }
export type Published = { seq: number; commit: string; least?: string }
/** The version is all there is to say where nothing tells which screens it has: a hub without packs, or an app from before
 *  they were told. */
export type DeviceState = 'Current' | 'Updates when it opens' | 'App update ready' | 'Not opened yet' | `Version ${string}`
export type UiRow = { label: string; value: string } | { label: string; at: number }

const servedLabel = (ui: DeviceUi) => ui.source === 'built-in' ? 'Built-in' : ui.seq ? `Bundle ${ui.seq}` : 'Bundle'
const matches = (commit: string | null | undefined, latest: Published) => !commit || (commit.length >= 7 && latest.commit.startsWith(commit))

// Only the shell can say which pack it has activated. A ready pack may still be waiting
// for a safe reload, and a failed trial can leave the previous UI running.
export function deviceStatus(d: Device, latest: Published | undefined, local: { ui?: ShellUi } | null, ready: number | null, restart: boolean): DeviceState {
  if (d.current && restart) return 'App update ready'
  const live = local?.ui
  const ui = d.app?.ui
  if (!latest || !(live || ui || d.loaded || (d.current && ready))) return d.app?.version ? `Version ${d.app.version}` : d.last_seen_at ? 'Updates when it opens' : 'Not opened yet'
  const same = ui && ui.commit.length >= 7 && latest.commit.startsWith(ui.commit)
  // An app too old for the newest screens stays with the ones it has until it is replaced itself.
  const old = latest.least && d.app?.version && d.app.version.localeCompare(latest.least, 'en', { numeric: true }) < 0, comes = old ? 'App update ready' : 'Updates when it opens'
  if (live) {
    const active = live.running ?? live.builtin
    return active === latest.seq && !(ui && ui.seq === active && !same) ? 'Current' : comes
  }
  // Elsewhere only a page's own report says it drew the published UI, unless the shell named
  // another pack after it (a reinstall or cleared bundles leave the built-in UI, which never reports).
  const loaded = d.loaded
  const overtaken = loaded && ui && d.app && d.app.at > loaded.at && !(ui.source === 'bundle' && ui.seq === loaded.seq)
  if (loaded && !overtaken && loaded.seq === latest.seq && matches(loaded.commit, latest)) return 'Current'
  // Closed, open with older screens, or open and not yet heard of: the newest come as it opens.
  return comes
}

const AWAY = 86_400_000
/** When a device that is not open was last, once that is a while ago. */
export const lastOpen = (d: Pick<Device, 'current' | 'online' | 'last_seen_at'>, now = hubNow()) =>
  !d.current && !d.online && d.last_seen_at && now - new Date(d.last_seen_at).getTime() > AWAY ? d.last_seen_at : null

// The UI lines under a device: loaded (with when, if a page said so), then served or downloaded when different.
export function deviceUiRows(d: Device, shell: ShellUi | null | undefined, ready: number | null): UiRow[] {
  if (shell) {
    const active = shell.running ?? shell.builtin
    const rows: UiRow[] = [{ label: 'Loaded UI', value: shell.running != null ? `Bundle ${active}` : `Built-in${active ? ` (${active})` : ''}` }]
    if (shell.ready != null && shell.ready > 0 && shell.ready !== active) rows.push({ label: 'Downloaded UI', value: `Bundle ${shell.ready}` })
    return rows
  }
  const loaded = d.loaded
  const served = d.app?.ui
  const rows: UiRow[] = [{ label: 'Loaded UI', value: loaded ? `Bundle ${loaded.seq}` : 'Not reported' }]
  if (loaded) rows.push({ label: 'Last loaded', at: loaded.at })
  if (served && !(loaded && served.source === 'bundle' && served.seq === loaded.seq)) rows.push({ label: 'Served UI', value: servedLabel(served) })
  if (ready != null && ready > 0 && ready !== loaded?.seq) rows.push({ label: 'Downloaded UI', value: `Bundle ${ready}` })
  return rows
}
