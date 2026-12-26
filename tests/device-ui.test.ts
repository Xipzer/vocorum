// A device's UI on the Updates page: what its shell would serve and what a page loaded are told apart.
import { expect, test } from 'vitest'
import { deviceStatus, deviceUiRows, lastOpen } from '../web/src/device-ui.ts'

const NOW = Date.parse('2026-12-16T12:00:00Z')
const DAY = 86_400_000
const latest = { seq: 37, commit: 'a1b2c3d4e5'.repeat(4) }
const served = { commit: latest.commit.slice(0, 12), source: 'bundle' as const, seq: 37 }
const device = (name: string, extra: object = {}) => ({
  id: name, name, created_at: NOW - 30 * DAY, last_seen_at: NOW - 4 * DAY, current: false, online: false, push: false, kind: 'app',
  app: { version: '0.2.68', build: null, platform: 'windows', ui: served, at: NOW - DAY }, ...extra,
})

test('a shell that would serve the newest bundle, with no page that loaded it, never reads as loaded', () => {
  for (const online of [false, true]) {
    const d = device('Sample tablet', { online })
    expect(deviceStatus(d, latest, null, null, false)).not.toBe('Current')
    const rows = deviceUiRows(d, null, null)
    expect(rows).toContainEqual({ label: 'Loaded UI', value: 'Not reported' })
    expect(rows).toContainEqual({ label: 'Served UI', value: 'Bundle 37' })
    expect(JSON.stringify(rows.find((r) => r.label === 'Loaded UI'))).not.toContain('37')
    expect(rows.some((r) => r.label === 'Last loaded')).toBe(false)
  }
  expect(deviceStatus(device('Sample tablet', { online: false }), latest, null, null, false)).toBe('Updates when it opens')
  expect(deviceStatus(device('Sample tablet', { online: true }), latest, null, null, false)).toBe('Updates when it opens')
})

test('a loaded report shows the bundle loaded, and the one served beside it when they differ', () => {
  const d = device('Sample laptop', { online: true, loaded: { seq: 36, commit: 'f'.repeat(40), at: NOW - 3 * DAY } })
  expect(deviceStatus(d, latest, null, null, false)).toBe('Updates when it opens')
  expect(deviceUiRows(d, null, null)).toEqual([
    { label: 'Loaded UI', value: 'Bundle 36' },
    { label: 'Last loaded', at: NOW - 3 * DAY },
    { label: 'Served UI', value: 'Bundle 37' },
  ])
  const same = device('Sample phone', { online: true, loaded: { seq: 37, commit: latest.commit, at: NOW - 60_000 } })
  expect(deviceStatus(same, latest, null, null, false)).toBe('Current')
  expect(deviceUiRows(same, null, null)).toEqual([{ label: 'Loaded UI', value: 'Bundle 37' }, { label: 'Last loaded', at: NOW - 60_000 }])
  // A loaded report under a commit other than the published one is not the published UI.
  expect(deviceStatus(device('Sample phone', { loaded: { seq: 37, commit: 'f'.repeat(40), at: NOW } }), latest, null, null, false)).toBe('Updates when it opens')
})

test('a stale loaded report keeps its own time, not the time the shell last connected', () => {
  const d = device('Sample desktop', { loaded: { seq: 37, commit: latest.commit, at: NOW - 10 * DAY } })
  expect(deviceUiRows(d, null, null)).toContainEqual({ label: 'Last loaded', at: NOW - 10 * DAY })
  expect(deviceStatus(d, latest, null, null, false)).toBe('Current')
})

test('the app this page runs in knows what it has loaded: the page itself', () => {
  const d = device('Sample desktop', { current: true, online: true })
  expect(deviceUiRows(d, { running: 36, ready: 37, builtin: 8 }, null)).toEqual([{ label: 'Loaded UI', value: 'Bundle 36' }, { label: 'Downloaded UI', value: 'Bundle 37' }])
  expect(deviceUiRows(d, { running: null, ready: null, builtin: 8 }, null)).toEqual([{ label: 'Loaded UI', value: 'Built-in (8)' }])
  expect(deviceStatus(d, latest, { ui: { running: 37, ready: null, builtin: 8 } }, null, false)).toBe('Current')
})

test('a newer served record naming another pack outranks an older loaded report', () => {
  const builtIn = { commit: 'b'.repeat(12), source: 'built-in' as const, seq: null }
  const loaded = { seq: 37, commit: latest.commit, at: NOW - 7 * DAY }
  // Reinstalled or cleared after the report: the shell now names its built-in UI.
  const after = device('Sample laptop', { online: true, loaded, app: { version: '0.2.68', build: null, platform: 'windows', ui: builtIn, at: NOW - DAY } })
  expect(deviceStatus(after, latest, null, null, false)).toBe('Updates when it opens')
  expect(deviceUiRows(after, null, null)).toContainEqual({ label: 'Served UI', value: 'Built-in' })
  // Another bundle named later outranks it too.
  const other = device('Sample laptop', { online: true, loaded, app: { version: '0.2.68', build: null, platform: 'windows', ui: { ...served, seq: 36 }, at: NOW - DAY } })
  expect(deviceStatus(other, latest, null, null, false)).toBe('Updates when it opens')
  // A served record from before the report does not, and neither does a newer one naming the same pack.
  const before = device('Sample laptop', { online: true, loaded, app: { version: '0.2.68', build: null, platform: 'windows', ui: builtIn, at: NOW - 8 * DAY } })
  expect(deviceStatus(before, latest, null, null, false)).toBe('Current')
  expect(deviceStatus(device('Sample laptop', { online: true, loaded }), latest, null, null, false)).toBe('Current')
})

test('an app too old for the newest screens is told to be updated itself, not that it will by itself', () => {
  const least = (version: string) => ({ ...latest, least: version })
  const older = { online: true, loaded: { seq: 36, commit: 'f'.repeat(40), at: NOW } }
  expect(['0.2.67', '0.2.68', '0.2.100', '0.3.0'].map((v) => deviceStatus(device('Sample desktop', older), least(v), null, null, false))).toEqual(['Updates when it opens', 'Updates when it opens', 'App update ready', 'App update ready'])
  // The app he looks at says the same of itself, also while the hub has an update of its own waiting.
  const here = device('Sample desktop', { current: true, app: { version: '0.2.68', build: null, platform: 'windows', at: NOW } })
  expect(['0.2.68', '0.2.100'].map((v) => deviceStatus(here, least(v), { ui: { running: 36, ready: null, builtin: 30 } }, null, false))).toEqual(['Updates when it opens', 'App update ready'])
  // What draws the newest is current, whatever they ask for.
  expect(deviceStatus(device('Sample desktop', { loaded: { seq: 37, commit: latest.commit, at: NOW } }), least('0.3.0'), null, null, false)).toBe('Current')
})

test('what is not known is never said: the version where no screens were told, and when a device was last open', () => {
  const app = { version: '0.2.68', build: null, platform: 'windows', at: NOW - DAY }
  expect(deviceStatus(device('Sample desktop', { app }), latest, null, null, false)).toBe('Version 0.2.68')
  expect(deviceStatus(device('Sample desktop'), undefined, null, null, false)).toBe('Version 0.2.68')
  expect(deviceStatus(device('Sample browser', { app: undefined }), latest, null, null, false)).toBe('Updates when it opens')
  expect(deviceStatus(device('Sample browser', { app: undefined, last_seen_at: null }), latest, null, null, false)).toBe('Not opened yet')
  // Only one that has been away for a while: neither this one, nor one that is open, nor one of today.
  expect(lastOpen(device('Sample phone'), NOW)).toBe(NOW - 4 * DAY)
  for (const near of [{ online: true }, { current: true }, { last_seen_at: NOW - DAY / 2 }, { last_seen_at: null }]) expect(lastOpen(device('Sample phone', near), NOW)).toBeNull()
})
