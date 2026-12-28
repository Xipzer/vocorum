// The Dashboard's and Threads' ages move on by themselves: a row is drawn again when its own age changes, not every 30 s.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'
import { openDashboardTab } from './dashboard-tab.ts'

const start = Date.parse('2026-12-22T09:00:20.000Z'), minute = 60_000
let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { await f?.stop() })

test.skipIf(!behaviour)('ages and the run clock move, and only the rows that say something else are drawn', async () => {
  const p = await f.page('desktop')
  try {
    await p.clock.install({ time: start })
    const failed = (id: string, title: string, ago: number) => ({ id, title, state: 'failed', error: 'It broke', since: new Date(start - ago).toISOString(), machine: 'studio', project: 'library', projectId: 'library' })
    const run = { id: '8009', title: 'A run', state: 'busy', since: new Date(start - 5 * minute).toISOString(), runStartedAt: start - 5 * minute, machine: 'studio', project: 'library', projectId: 'library', lastStep: 'Reading' }
    const sessions = [failed('8001', 'Just failed', 10_000), failed('8002', 'Failed this morning', 150 * minute), failed('8003', 'Failed two days ago', 2 * 1440 * minute + 5 * minute), run]
    await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines: [], sessions, server_time_ms: start } }))
    await f.go(p, NO_CHAT)
    await openDashboardTab(p, 'Failed')
    // Off the rows: under the pointer a row's age gives its place to Dismiss.
    await p.mouse.move(2, 400)
    const age = (title: string) => p.locator(':is(.ov-item, .run-row)', { hasText: title }).locator('.ov-age').innerText()
    await p.locator(':is(.ov-item, .run-row)', { hasText: 'Just failed' }).waitFor()
    const ages = async () => [await age('Just failed'), await age('Failed this morning'), await age('Failed two days ago')]
    await expect.poll(ages).toEqual(['now', '2h', '2d'])
    const draws = () => p.evaluate(() => (window as unknown as { perfLog: () => { draws: Record<string, number> } }).perfLog().draws)
    await p.clock.fastForward(1000)
    const before = await draws()
    for (let i = 0; i < 4; i++) { await p.clock.fastForward(31_000); await p.waitForTimeout(100) }
    await expect.poll(ages).toEqual(['2m', '2h', '2d'])
    const after = await draws()
    expect(after['overview']! - before['overview']!).toBe(0)
    // Two minutes: the young failure twice, no other failure at all. (React may look at a row once more, unchanged,
    // the first time its age moves.)
    const redrawn = after['overview-row']! - before['overview-row']!
    expect(redrawn).toBeGreaterThanOrEqual(2)
    expect(redrawn).toBeLessThanOrEqual(3)
    await openDashboardTab(p, 'Running')
    await p.mouse.move(2, 400)
    await expect.poll(() => age('A run')).toBe('7m')
    await p.clock.fastForward(60_000)
    await expect.poll(() => age('A run')).toBe('8m')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a run keeps its clock while the pointer rests on it and its step changes', async () => {
  const p = await f.page('desktop')
  try {
    const id = f.demo.website.id, begun = Date.now() - 5 * minute
    const run = { id, title: 'A run', state: 'busy', since: new Date(begun).toISOString(), runStartedAt: begun, machine: 'studio', project: 'library', projectId: 'library', lastStep: 'Reading' }
    await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines: [], sessions: [run], server_time_ms: Date.now() } }))
    await f.go(p, NO_CHAT)
    await openDashboardTab(p, 'Running')
    const row = p.locator(':is(.ov-item, .run-row)', { hasText: 'A run' })
    await row.hover()
    expect(await row.locator('.ov-age').textContent()).toBe('5m')
    f.hub.events.send('SESSION_STATE', { ...run, lastStep: 'Writing', server_time_ms: Date.now() }, { channelId: id })
    await expect.poll(() => row.locator('.ov-line').innerText()).toBe('Writing')
    expect(await row.locator('.ov-age').textContent()).toBe('5m')
  } finally { await p.context().close() }
}, 60_000)
