import { expect, test } from 'vitest'
import { failingLine, hoursOf, reasonOf, scheduleOf, statusOf, unitNames } from '../src/services.ts'

test('unit names from commands and unit file paths', () => {
  const text = [
    'npx tsc && systemctl --user restart speech-endpoint && systemctl --user is-active speech-endpoint',
    'systemctl --user enable --now blog-web.service blog-refresh.timer',
    "systemd-run --user --unit=feed-sync --on-active=30s node sync.js",
    'cat > ~/.config/systemd/user/backup-relay.service <<EOF',
  ].join('\n')
  expect([...unitNames(text)].sort()).toEqual(['backup-relay', 'blog-refresh', 'blog-web', 'feed-sync', 'speech-endpoint'])
})

test('status from systemd states', () => {
  expect(statusOf({ ActiveState: 'active', SubState: 'running' })).toBe('running')
  expect(statusOf({ ActiveState: 'active', SubState: 'waiting' })).toBe('waiting')
  expect(statusOf({ ActiveState: 'activating', SubState: 'auto-restart' })).toBe('restarting')
  expect(statusOf({ ActiveState: 'failed', SubState: 'failed' })).toBe('failed')
  expect(statusOf({ ActiveState: 'inactive', SubState: 'dead' })).toBe('stopped')
})

test('how often a timer runs, in words', () => {
  const cal = (spec: string) => scheduleOf({ TimersCalendar: `{ OnCalendar=${spec} ; next_elapse=Sun 2026-12-06 06:20:00 GMT }` })
  expect(cal('*-*-* 00/2:20:00')).toBe('every 2 hours')
  expect(cal('*-*-* *:00/15:00')).toBe('every 15 minutes')
  expect(cal('*-*-* *:05:00')).toBe('every hour')
  expect(cal('*-*-* 09:30:00')).toBe('every day at 09:30')
  expect(cal('Mon *-*-* 07:00:00')).toBe('every Monday at 07:00')
  expect(cal('*-*-01 00:00:00')).toBe('*-*-01 00:00:00')
  expect(scheduleOf({ TimersMonotonic: '{ OnUnitActiveUSec=2h ; next_elapse=1h 59min }' })).toBe('every 2 hours')
  expect(scheduleOf({ TimersMonotonic: '{ OnUnitActiveUSec=1min ; next_elapse=10s }' })).toBe('every minute')
  expect(scheduleOf({})).toBe(null)
})

test("a failed run's reason: the first line that says what failed, without colours, tags or a test's file", () => {
  const log = ['[sync] core tests (failed files alone, last run)', '[sync]   \x1b[41m\x1b[1m FAIL \x1b[22m\x1b[49m tests/status-tap.browser.test.ts > goes to the top', '[sync]   TimeoutError: locator.waitFor: Timeout 10000ms exceeded.', '{"threadId":"1"}'].join('\n')
  expect(failingLine(log)).toBe('goes to the top')
  expect(failingLine('× web/a.spec.tsx > menu > opens')).toBe('menu > opens')
  expect(failingLine('Error: connect ECONNREFUSED 127.0.0.1:5432')).toBe('Error: connect ECONNREFUSED 127.0.0.1:5432')
  expect(failingLine('starting\nexit status 3')).toBe('exit status 3')
  // A key the job printed is never shown whole.
  const shown = reasonOf('Error: request failed with key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ')!
  expect(shown).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789')
  expect(shown).toMatch(/^Error: request failed with key /)
  expect(failingLine('')).toBe(null)
})

test('a timer of a fixed hour gives it with the zone it is in, for a device elsewhere', () => {
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone, cal = (spec: string) => hoursOf({ TimersCalendar: `{ OnCalendar=${spec} ; next_elapse=n/a }` }).hours
  expect(cal('*-*-* 09:30:00')).toEqual({ cron: '30 9 * * *', zone })
  expect(cal('Sun *-*-* 04:00:00')).toEqual({ cron: '0 4 * * 7', zone })
  for (const other of ['*-*-* 00/2:20:00', '*-*-* *:00/15:00', 'Mon..Fri *-*-* 09:00:00', '*-*-01 00:00:00']) expect(cal(other), other).toBeUndefined()
})
