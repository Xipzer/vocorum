// The Dashboard's and Threads' ages move on by themselves: a row is drawn again when its own age changes, not every 30 s.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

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
    await f.go(p, '#/overview')
    const age = (title: string) => p.locator('.ov-item', { hasText: title }).locator('.ov-age').innerText()
    await p.locator('.ov-item', { hasText: 'Just failed' }).waitFor()
    const ages = async () => [await age('Just failed'), await age('Failed this morning'), await age('Failed two days ago'), await age('A run')]
    await expect.poll(ages).toEqual(['now', '2h', '2d', '5m'])
    const draws = () => p.evaluate(() => (window as unknown as { perfLog: () => { draws: Record<string, number> } }).perfLog().draws)
    await p.clock.fastForward(1000)
    const before = await draws()
    for (let i = 0; i < 4; i++) { await p.clock.fastForward(31_000); await p.waitForTimeout(100) }
    await expect.poll(ages).toEqual(['2m', '2h', '2d', '7m'])
    const after = await draws()
    expect(after['overview']! - before['overview']!).toBe(0)
    // Two minutes: the young failure twice, no other failure at all.
    expect(after['overview-row']! - before['overview-row']!).toBe(2)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a run keeps its clock while the pointer rests on it and its step changes', async () => {
  const p = await f.page('desktop')
  try {
    const id = f.demo.website.id, begun = Date.now() - 5 * minute
    const run = { id, title: 'A run', state: 'busy', since: new Date(begun).toISOString(), runStartedAt: begun, machine: 'studio', project: 'library', projectId: 'library', lastStep: 'Reading' }
    await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines: [], sessions: [run], server_time_ms: Date.now() } }))
    await f.go(p, '#/overview')
    const row = p.locator('.ov-item', { hasText: 'A run' })
    await row.hover()
    expect(await row.locator('.ov-age').textContent()).toBe('5m')
    f.hub.events.send('SESSION_STATE', { ...run, lastStep: 'Writing', server_time_ms: Date.now() }, { channelId: id })
    await expect.poll(() => row.locator('.ov-line').innerText()).toBe('Writing')
    expect(await row.locator('.ov-age').textContent()).toBe('5m')
  } finally { await p.context().close() }
}, 60_000)
