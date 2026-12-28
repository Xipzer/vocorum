// A scheduled job's page reads plainly: how often it runs and how its last run went, with the
// first line of the log that says why it failed; its next run; Run now and Pause schedule (not a
// red Stop); no "Waiting since" the timer's start. Its history gathers the many new versions one
// run makes into one row. FOLD_SHOTS takes the page in both themes.

import { openDashboardTab } from './dashboard-tab.ts'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
let state: string
const REASON = 'the chat goes to its top'
const stampOf = (ms: number) => new Date(ms).toISOString()
const unit = (id: string, extra: Record<string, unknown> = {}) => ({ Id: id, Description: '', LoadState: 'loaded', ActiveState: 'active', SubState: 'running', Result: 'success', MainPID: 0, NRestarts: 0, FragmentPath: `${process.env['HOME']}/.config/systemd/user/${id}`, UnitFileState: 'enabled', ...extra })
const units = () => [
  unit('vocorum-sync.timer', { Description: 'Vocorum sync', SubState: 'waiting', Triggers: 'vocorum-sync.service', ActiveEnterTimestamp: stampOf(Date.now() - 9 * 86_400_000), TimersCalendar: '{ OnCalendar=*-*-* 00/2:20:00 ; next_elapse=n/a }', next: (Date.now() + 96 * 60_000) * 1000 }),
  unit('vocorum-sync.service', { Description: 'Vocorum sync', ActiveState: 'failed', SubState: 'failed', Result: 'exit-code', InvocationID: 'run-0427', ExecMainExitTimestamp: stampOf(Date.now() - 24 * 60_000), InactiveEnterTimestamp: stampOf(Date.now() - 24 * 60_000) }),
]

beforeAll(async () => {
  if (!ready) return
  state = path.join(fs.mkdtempSync(path.join(process.env['TMPDIR'] ?? '/tmp', 'timer-services-')), 'systemctl.json')
  process.env['FAKE_SYSTEMCTL_STATE'] = state
  process.env['VOCORUM_SYSTEMCTL'] = path.resolve(import.meta.dirname, 'fake-systemctl.mjs')
  fs.writeFileSync(state, JSON.stringify({ units: units(), journal: { 'run-0427': ['[sync] core tests (failed files alone, last run)', `[sync]   \x1b[41m FAIL \x1b[49m tests/status-tap.browser.test.ts > ${REASON}`, '[sync]   TimeoutError: locator.waitFor: Timeout 10000ms exceeded.'].join('\n') } }))
  f = await startFold()
  // Two runs, each moving the checkout four times, and the last one failing.
  const at = (minutesAgo: number) => Date.now() - minutesAgo * 60_000
  const commits = ['1a2b3c4', '2b3c4d5', '3c4d5e6', '4d5e6f7', '5e6f7a8', '6f7a8b9', '7a8b9c0', '8b9c0d1', '9c0d1e2']
  for (const [run, start] of [[0, 150], [1, 30]] as const)
    for (let i = 0; i < 4; i++) await f.hub.store.addServiceEvent({ unit: 'vocorum-sync.service', at: at(start - i * 2), kind: 'version', detail: `${commits[run * 4 + i]} → ${commits[run * 4 + i + 1]}` })
  await f.hub.store.addServiceEvent({ unit: 'vocorum-sync.service', at: at(24), kind: 'failed', detail: REASON })
  await f.hub.store.addServiceEvent({ unit: 'vocorum-sync.service', at: at(144), kind: 'failed', detail: 'exit-code' })
  await f.hub.sessions.services.poll()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

async function open(theme: 'vocorum' | 'dark' = 'vocorum') {
  const p = await f.page('desktop', theme === 'dark' ? { theme: 'dark' } : {})
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await openDashboardTab(p, 'Services')
  await p.locator('.service-row', { hasText: 'vocorum-sync' }).click()
  await p.locator('.service-detail .history li').first().waitFor()
  return p
}
const panel = (p: Page) => p.locator('.service-detail')

test.skipIf(!behaviour)('a timer reads how often it runs and why its last run failed; Run now and Pause schedule; one row per run of new versions', async () => {
  const p = await open()
  const line = panel(p).locator('.status-row')
  // The line as read: WebKit ends it with a line break (the reason is a block of its own).
  const said = async () => (await line.innerText()).trim()
  expect(await said()).toBe(`Runs every 2 hours · last run failed 24 min ago: ${REASON}`)
  expect(await line.getAttribute('class')).toContain('bad')
  expect(await panel(p).innerText()).not.toContain('since')
  expect(await panel(p).locator('dt').allTextContents()).toEqual(['Next run', 'Failed runs, 7 days'])
  expect(await panel(p).locator('.service-actions button').allTextContents()).toEqual(['Run now', 'Pause schedule', ' Ask agent'])
  // History: one row per run's versions, the run's first commit to its last.
  const rows = (await panel(p).locator('.history li').allInnerTexts()).map((r) => r.trim())
  expect(rows.filter((r) => r.includes('new versions'))).toEqual([expect.stringMatching(/4 new versions · 5e6f7a8 → 9c0d1e2$/), expect.stringMatching(/4 new versions · 1a2b3c4 → 5e6f7a8$/)])
  // A failed run says why, once; an older hub's record (systemd's word) says only Failed.
  expect(rows.filter((r) => r.includes('Failed'))).toEqual([expect.stringMatching(new RegExp(`Failed: ${REASON}$`)), expect.stringMatching(/Failed$/)])
  expect(rows.some((r) => r.includes('New version'))).toBe(false)
  // Run now starts the job once; the schedule stays.
  await panel(p).getByRole('button', { name: 'Run now' }).click()
  // The second press of a double one does not answer.
  await p.waitForTimeout(600)
  await p.getByRole('alertdialog').getByRole('button', { name: 'Run now' }).click()
  await expect.poll(said).toBe('Runs every 2 hours · running now')
  expect(await panel(p).getByRole('button', { name: 'Running' }).isDisabled()).toBe(true)
  // Pause stops the timer, not the job, and the page says the schedule is paused; Resume starts it.
  await panel(p).getByRole('button', { name: 'Pause schedule' }).click()
  // The second press of a double one does not answer.
  await p.waitForTimeout(600)
  await p.getByRole('alertdialog').getByRole('button', { name: 'Pause schedule' }).click()
  await expect.poll(said).toBe('Schedule paused · running now')
  expect(await panel(p).locator('dd').first().innerText()).toBe('paused')
  await panel(p).getByRole('button', { name: 'Resume schedule' }).click()
  // The second press of a double one does not answer.
  await p.waitForTimeout(600)
  await p.getByRole('alertdialog').getByRole('button', { name: 'Resume schedule' }).click()
  await expect.poll(said).toBe('Runs every 2 hours · running now')
  fs.writeFileSync(state, JSON.stringify({ ...JSON.parse(fs.readFileSync(state, 'utf8')), units: units() }))
  await f.hub.sessions.services.poll()
  await p.context().close()
}, 90_000)

for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!stills)(`stills: the vocorum-sync page, ${theme} theme`, async () => {
    const p = await open(theme)
    await still(p, `timer-service-${theme}`)
    await p.context().close()
  }, 90_000)
