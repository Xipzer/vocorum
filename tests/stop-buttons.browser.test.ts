// What stops or ends something has one look wherever it stands (web/src/StopButton.tsx, stop-kit.ts). Most surfaces are read by
// every-surface.browser.test.ts; here are those that show one only while something runs, or under a mouse.
import { afterAll, expect, test } from 'vitest'
import { openDashboardTab } from './dashboard-tab.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { STATES } from './states-kit.ts'
import { drawnStops, stops } from './stop-kit.ts'
import { ago, channels, chat, fillSurfaces, fleet, MIN, panel, walkSurfaces, type Filled, type Surface, type Walk } from './surfaces-kit.ts'

const check = test.skipIf(!behaviour)
let all: Promise<{ f: Fold; s: Filled }> | undefined
const filled = () => (all ??= startFold().then(async (f) => ({ f, s: await fillSurfaces(f) })))
afterAll(async () => { await (await all)?.f.stop() })

const RUNS = ['Draw the harbour map', 'Sort the pictures by day', 'Tidy the changelog', 'Find why the weather page is slow on its first visit', 'Site speed']
/** Five agents at work, one under the other. */
const running = async (at: Walk) => {
  const { p, f, s, touch } = at, ids = [f.demo.thread.id, f.demo.website.id, s.pier.id, s.mill.id, s.quiet.id]
  await fleet(at)
  await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines: [], server_time_ms: Date.now(), sessions: RUNS.map((title, i) => ({ id: ids[i], title, state: 'busy', since: ago((i + 1) * MIN), runStartedAt: Date.now() - (i + 1) * MIN, machine: 'studio', project: 'library', projectId: null, lastStep: 'Reading the album', model: { id: 'claude-opus-5-6', provider: 'anthropic', effort: 'high' } })) } }))
  await channels(at)
  const list = (await openDashboardTab(p, 'Running', touch)).locator('.ov-section.busy')
  await list.locator('.run-row').nth(4).waitFor()
  return list
}
const OWN: Surface[] = [
  { name: 'an agent at work', on: ['iPad', 'phone'], walk: async (at) => {
    const { p, press, look, s } = at
    await fleet(at); await chat(at, s.pier.id); await press(p.locator('.chat-header .chat-title'))
    await p.locator('.agent-now .button').waitFor(); await look('Page of a thread, its agent at work')
  } },
  { name: 'five agents', walk: async (at) => {
    const list = await running(at)
    if (!at.touch) await list.locator('.run-row').first().hover()
    await at.look('Agents, five at work')
  } },
  { name: 'rows under a mouse', on: ['computer'], walk: async (at) => {
    const { p, look } = at
    await panel(at, 'Services')
    for (const [name, where] of [['shop-api', 'Services, a row'], ['node server.js', 'Services, a program an agent started']] as const) { await p.locator('.machines-panel .hold-row', { hasText: name }).first().hover(); await look(where) }
  } },
]
// Where one stands, and which of its three looks it has there: a walk that no longer reaches it would find nothing wrong.
const BOTH = { 'One service, its history': 'button', 'One service, what a restart did': 'button', 'Settings, Setup and health, together with Discord': 'button' }
const SEEN = {
  computer: { ...BOTH, 'Agents, five at work': 'sign', 'Services, a row': 'sign', 'Services, a program an agent started': 'sign', 'At work, all of it': 'button' },
  phone: { ...BOTH, 'Page of a thread, its agent at work': 'button', 'Agents, five at work': 'sign', 'At work, all of it': 'button sign' },
}
for (const screen of ['computer', 'phone'] as const) check.concurrent(`what stops something has one look, also where it comes and goes: ${screen}`, async () => {
  const { f, s } = await filled(), wrong: Record<string, string[]> = {}, seen: Record<string, string> = {}
  const missed = await walkSurfaces(f, s, screen, async (p, where) => {
    const found = await drawnStops(p), out = found.flatMap((one) => one.wrong)
    if (out.length) wrong[where] = out
    if (found.length) seen[where] = [...new Set(found.map((one) => one.as))].sort().join(' ')
  }, /^(an agent at work|five agents|rows under a mouse|services, all of them|at work|moving from Discord)$/, undefined, [...OWN, ...STATES])
  expect(wrong).toEqual({})
  expect(seen).toMatchObject(SEEN[screen])
  expect(missed, 'not reached, so not read').toEqual([])
}, 300_000)

// One stands in every row of the list he looks at most: they end on one line, inside their cards, and make none of them taller.
check('on a phone the Stop of each running agent takes no room of its own', async () => {
  const { f, s } = await filled()
  let read: unknown
  await walkSurfaces(f, s, 'phone', async (p) => {
    read = await p.locator('.run-row').evaluateAll((rows) => {
      const tall = () => rows.map((row) => row.getBoundingClientRect().height), buttons = rows.map((row) => row.querySelector<HTMLElement>('.run-tools .soft-danger')!)
      const at = buttons.map((one, i) => { const r = one.getBoundingClientRect(), sign = one.querySelector('svg')!.getBoundingClientRect(), row = rows[i]!.getBoundingClientRect(); return [Math.min(r.width, 44), Math.round(row.right - sign.right), Math.round(sign.top + sign.height / 2 - row.top - row.height / 2)].join() })
      const withIt = tall()
      for (const one of buttons) one.style.display = 'none'
      return { at: [...new Set(at)], same: withIt.join() === tall().join(), rows: rows.length }
    })
  }, /^five agents$/, undefined, OWN)
  expect(read).toEqual({ at: ['32,12,0'], same: true, rows: 5 })
}, 120_000)

check('one that is drawn another way is found', async () => {
  const { f, s } = await filled()
  let found: string[] = []
  await walkSurfaces(f, s, 'computer', async (p) => {
    await p.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', `<div style="position: fixed; inset: 0; z-index: 99"><button class="button soft-danger">Stop</button><button class="link-button soft-danger">End</button><button class="button danger" id="danger">End link</button>
        <button class="button" id="plain">Stop</button><button id="bare">Stop all</button><button class="button soft-danger" id="bald" style="background: none">Stop sharing</button><button class="button" aria-label="Stop shop-api" id="named"><svg width="16" height="16"></svg></button></div>`)
    })
    found = await stops(p)
  }, /^five agents$/, undefined, OWN)
  expect([...new Set(found.map((one) => /^"[^"]+"/.exec(one)![0]))]).toEqual(['"End link"', '"Stop"', '"Stop all"', '"Stop sharing"', '"Stop shop-api"'])
}, 120_000)
