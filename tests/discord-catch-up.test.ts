// What did not come over from Discord is asked for again, each time after longer, also where one run takes most of an hour.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, vi } from 'vitest'

const run = vi.hoisted(() => ({ works: false, job: true, at: 0, begun: [] as number[] }))
vi.mock('../src/discord/side.ts', async (real) => ({ ...(await real<object>()), discordPeer: () => '/made-up', readSide: () => ({ servers: [{ id: '1', name: 'Shed' }] }), going: () => false }))
vi.mock('../src/discord/theirs.ts', async (real) => ({ ...(await real<object>()), discordRuns: async () => true }))
vi.mock('../src/discord/bring.ts', async (real) => ({ ...(await real<object>()), goOnBringing: async () => {}, running: async () => run.works && run.job }))
vi.mock('../src/discord/connect.ts', async (real) => ({
  ...(await real<object>()),
  trustNow: async () => {},
  startHistory: async () => { if (!run.works) { run.works = true; run.begun.push(run.at) } },
}))
const { CatchUp } = await import('../src/discord/move.ts')

test.each([[1, true], [3, true], [39, true], [39, false]])('a file that never comes is asked for a few times in a day, with runs of %i minutes (a job of the hub: %s)', async (long, job) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'catch-up-')), file = path.join(root, 'import', 'report.json')
  fs.mkdirSync(path.dirname(file))
  // A run writes its report anew from its start, and comes to the file at its end.
  const say = (files_failed: number, minute: number | null) => fs.writeFileSync(file, JSON.stringify({ finished: minute === null ? null : new Date(minute * 60_000).toISOString(), guilds: { 1: { whole: true, files_failed, gaps: {} } } }))
  Object.assign(run, { works: false, job, begun: [] })
  say(1, 0)
  const catchUp = new CatchUp({ root } as never)
  for (let minute = 1; minute < 24 * 60; minute++) {
    run.at = minute
    if (run.works && minute - run.begun.at(-1)! >= long) {
      run.works = false
      say(1, minute)
    } else if (run.works) say(0, null)
    await catchUp.look(minute * 60_000)
  }
  fs.rmSync(root, { recursive: true })
  expect(run.begun.length).toBeGreaterThan(5)
  expect(run.begun.length).toBeLessThan(10)
  const waits = run.begun.slice(1).map((at, i) => at - run.begun[i]!)
  expect(waits).toEqual([...waits].sort((a, b) => a - b))
})
