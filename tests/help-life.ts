// The life on the made-up hub of Help that no made-up bot can bring: what its computers measure, what runs on them, what was asked and
// done, and with whom a thread is shared. Said in the hub's place, in its own shapes. Everybody and everything in it is invented.
import type { BrowserContext } from 'playwright-core'
import type { TodayRun } from '../src/today-types.ts'
import type { startHelpHub } from './help-hub.ts'
import { ago, service } from './surfaces-kit.ts'

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
type Hub = Awaited<ReturnType<typeof startHelpHub>>

export async function fillLife(context: BrowserContext, { busy, t1, t2, t3, vocorum, website, recipes }: Hub) {
  const say = (path: string, json: (url: URL) => unknown) => context.route((u) => u.pathname === path, (r) => (r.request().method() === 'GET' ? r.fulfill({ json: json(new URL(r.request().url())) }) : r.fallback()))
  const now = Date.now(), morning = new Date().setHours(9, 0, 0, 0) + DAY

  // The computers.
  await say('/client/machines/live', () => ({ every_s: 10, machines: [
    { name: 'workstation', cpu: [38, 61, 22, 47, 55, 30, 71, 26], mem: { used: 21e9, total: 64e9 }, disk: { used: 610e9, total: 2000e9 }, at: Date.now() },
    { name: 'laptop', cpu: [6, 11, 4, 9], mem: { used: 7e9, total: 16e9 }, disk: { used: 240e9, total: 512e9 }, at: Date.now() },
  ] }))
  await context.route('**/client/machines/*/log', (r) => r.fulfill({ json: { lines: r.request().url().includes('laptop')
    ? [{ at: now - 80_000, level: 'info', text: '[RUN] started in dotfiles' }, { at: now - 5000, level: 'warn', text: '[NET] slow answer, asked again' }]
    : [{ at: now - 90_000, level: 'info', text: '[RUN] started in vocorum' }, { at: now - 60_000, level: 'info', text: '[RUN] 134 tests passed' }] } }))
  await context.route('**/client/machines/*/services', (r) => r.fulfill({ json: { services: [] } }))
  await say('/client/services', () => ({ available: true, host: { machine: 'workstation', here: ['workstation'], memory: 64e9 }, services: [
    service('website-preview', { description: 'The website as it will be', project: 'website', threads: [t2.id], memory: 21e7 }),
    service('recipe-api', { description: 'Recipes for the app', project: 'recipe-app', memory: 34e7 }),
    service('photo-sync', { description: 'Photos to the big disk', status: 'failed', lastRun: { at: ago(4 * MIN), ok: false, error: 'The disk is full' } }),
  ] }))
  await say('/client/services/programs', () => ({ programs: [] }))
  const limits = (used: number, week: number) => [{ id: 'five_hour', label: '5 hour limit', used, window: 5 * HOUR, resets_at: now + 2 * HOUR }, { id: 'seven_day', label: 'Weekly limit', used: week, window: 7 * DAY, resets_at: now + 3 * DAY }]
  await say('/client/usage/plans', () => ({ silent: [], accounts: [
    { id: 'claude:sam', machine: 'workstation', machines: ['workstation', 'laptop'], provider: 'Claude', kind: 'plan', name: 'Max', account: 'sam@example.com', status: 'ok', active: true, active_on: ['workstation'], limits: limits(34, 58), threads: [], read_at: now },
    { id: 'chatgpt:sam', machine: 'laptop', machines: ['laptop'], provider: 'ChatGPT', kind: 'plan', name: 'Plus', account: 'sam@example.com', status: 'ok', active: true, limits: limits(8, 21), threads: [], read_at: now },
  ] }))

  // What became of the work.
  const day = (text: string, at: number, state: TodayRun['state']) => ({ text, at, state })
  await say('/client/today', (u) => ({ since: Number(u.searchParams.get('since')), jobs: {}, threads: [
    { ...day('Alt text goes from the composer to the picture', now - 50 * MIN, 'landed'), id: t1.id, title: 'Alt text for attachments', project: 'vocorum', machine: 'workstation', runs: 2 },
    { ...day('The shell starts in 0.18 s', now - 2 * HOUR, 'landed'), id: t3.id, title: 'Slow shell startup', project: 'dotfiles', machine: 'laptop', runs: 2 },
  ] }))
  const ask = (id: string, thread: string, title: string, words: string, state: string, note?: string) => ({ id, machine: 'workstation', thread, title, words, state, note, at: now - 3 * HOUR, changed: now - 20 * MIN })
  await say('/client/asks', () => ({ missing: [], asks: [
    ask('a1', t2.id, 'Move site to static hosting', 'Keep the old blog links working', 'waiting-you', 'Redirects, or copies of the pages?'),
    ask('a2', busy.id, 'Speed up the test suite', 'Under two minutes, please', 'doing'),
    ask('a3', busy.id, 'Speed up the test suite', 'Then write down how you did it', 'open'),
    ask('a4', t1.id, 'Alt text for attachments', 'Push it and update the changelog', 'done', 'Pushed, with a line in the changelog'),
  ] }))
  await say('/client/routines', () => ({ machines: [{ machine: 'workstation', updated_at: now, routines: [
    { id: 'r1', prompt: 'Check all links on the website', schedule: '0 9 * * 1 (UTC)', channel_id: website.id, thread_id: null, agent: 'build', model: null, next_run: new Date(morning).toISOString(), status: 'active' },
    { id: 'r2', prompt: 'Run every test and say what broke', schedule: '0 5 * * * (UTC)', channel_id: vocorum.id, thread_id: null, agent: 'build', model: null, next_run: new Date(now + 9 * HOUR).toISOString(), status: 'active' },
  ] }] }))
  await say('/client/schedules', () => ({ schedules: [{ id: '701', kind: 'message', channel_id: recipes.id, content: 'Try the new search with ten recipes', next_at: now + 4 * HOUR, status: 'pending', cron: null, message_id: null, last_run_at: null, created_at: now - HOUR }], revision: 0, revision_epoch: 'help' }))

  // Whom a thread is shared with.
  await say('/client/shares/readers', () => ({}))
  await context.route('**/client/shares/look', (r) => r.fulfill({ json: { people: [], refused: [], items: [{ id: busy.id, name: 'Speed up the test suite', threads: null, messages: 6, files: 1 }] } }))
  await context.route('**/client/shares/found', (r) => r.fulfill({ json: { items: [] } }))
}
