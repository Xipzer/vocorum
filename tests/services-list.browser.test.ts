// Services in Machines: what is broken first, with its reason and what can be done beside it; a search and three
// filters; the rest folded by project with the memory it holds. An action asks first and the service's page says
// what it did. FOLD_SHOTS=after takes stills.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { MachineService, Service, ServiceEvent, StartedProgram } from '../web/src/api.ts'
import type { LogLine } from '../web/src/log-lines.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { engine, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, MB = 1024 ** 2, GB = 1024 ** 3
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const one = (name: string, more: Partial<Service> = {}): Service => ({ unit: `${name}.service`, kind: 'service', description: '', status: 'running', sub: 'running', pid: 41, since: ago(5 * HOUR), restarts: 0, enabled: true, transient: false, version: null, next: null, threads: [], timer: null, runs: null, ...more })
const timer = (name: string, more: Partial<Service> = {}, job: Partial<Service> = {}): Service[] => [
  one(name, { unit: `${name}.timer`, kind: 'timer', status: 'waiting', next: new Date(Date.now() + 6 * MIN + 5000).toISOString(), runs: `${name}.service`, schedule: 'every 2 hours', ...more }),
  one(name, { status: 'waiting', timer: `${name}.timer`, project: more.project, lastRun: { at: ago(HOUR), ok: true, error: null }, ...job }),
]
const LONG = 'nightly-inventory-export-and-reconciliation-worker-for-every-warehouse'
function fleet(thread: string): Service[] {
  return [
    one('price-feed', { status: 'restarting', restarts: 14, project: 'trading', description: 'Prices from three exchanges', threads: [thread], lastRun: { at: ago(MIN), ok: false, error: 'connect ECONNREFUSED 127.0.0.1:5432' } }),
    ...timer('site-nightly', { project: 'shop', description: 'Browser tests of the shop', threads: [thread] }, { status: 'failed', lastRun: { at: ago(18 * HOUR), ok: false, error: 'the search page keeps its filter after Back' } }),
    one('bench-h102', { status: 'failed', transient: true, enabled: false, since: ago(9 * DAY) }),
    one('shop-api', { project: 'shop', description: 'Orders and stock on :8787', memory: 412 * MB, since: ago(4 * DAY), version: 'a41f9c2', threads: [thread] }),
    one('shop-web', { project: 'shop', description: 'The shop on :3000', memory: 230 * MB }),
    one('shop-preview', { project: 'shop', status: 'stopped', since: null, description: 'Preview of the next release' }),
    one(LONG, { project: 'shop', memory: 31 * MB, description: 'Counts every shelf once a night and writes what changed' }),
    one('stt', { project: 'speech', description: 'Voice notes to text', memory: 1.5 * GB, since: ago(2 * DAY) }),
    one('tts', { project: 'speech', description: 'Text to a voice', memory: 710 * MB, since: ago(2 * DAY) }),
    ...timer('speech-tidy', { project: 'speech', description: 'Clears old recordings' }),
    one('worker-a', { project: 'trading', memory: 91 * MB }), one('worker-b', { project: 'trading', memory: 88 * MB }),
    one('notes-sync', { description: 'Notes from the phone', memory: 24 * MB }),
    one('disk-watch', { description: 'Says when a disk is nearly full', memory: 11 * MB }),
  ]
}
// A one-off that came again, with what an older hub wrote: every commit made beside its run, at the run's own time.
const DISK = Date.now() - 3 * HOUR
const disk = (unit: string): ServiceEvent[] => [
  { unit, at: DISK + 5000, kind: 'appeared', detail: 'running' },
  ...['c → d', 'b → c', 'a → b'].map((detail) => ({ unit, at: DISK, kind: 'version', detail })),
  { unit, at: DISK - HOUR, kind: 'removed', detail: null },
  { unit, at: DISK - 2 * HOUR, kind: 'appeared', detail: 'running' },
]
const history = (unit: string): ServiceEvent[] => unit === 'disk-watch.service' ? disk(unit) : unit !== 'shop-api.service' ? [] : [
  { unit, at: Date.now() - 2 * HOUR, kind: 'version', detail: '9c1e0b7 → a41f9c2' },
  { unit, at: Date.now() - 3 * DAY, kind: 'crashed', detail: null },
  { unit, at: Date.now() - 3 * DAY - MIN, kind: 'crashed', detail: null },
  { unit, at: Date.now() - 12 * DAY, kind: 'crashed', detail: null },
]
const panel = (p: Page) => p.locator('.machines-panel')
const broken = (p: Page, name: string) => panel(p).locator('.service-broken', { hasText: name })
const row = (p: Page, name: string) => panel(p).locator('.service-hold', { hasText: name })
const words = async (l: ReturnType<Page['locator']>) => (await l.innerText()).replace(/\s+/g, ' ').trim()

type Setup = { size?: 'desktop' | 'phone'; theme?: string; services?: Service[]; host?: object | null; fail?: string; programs?: StartedProgram[]; log?: () => LogLine[] | null; left?: string[]; /** Machines that are off. */ gone?: string[]; elsewhere?: MachineService[] }
async function open({ size = 'desktop', theme = 'vocorum', services = fleet(f.demo.thread.id), host = { machine: 'workstation', memory: 62 * GB }, fail, programs, log, left = [], elsewhere, gone = [] }: Setup = {}) {
  const p = await f.page(size, { theme })
  const asked: string[] = []
  let list = services
  await p.route('**/client/services', (r) => r.fulfill({ json: { available: true, services: list, ...(host && { host }) } }))
  if (elsewhere || gone.length) await p.route('**/client/overview', async (r) => {
    const now = await (await r.fetch()).json() as { machines: object[] }
    await r.fulfill({ json: { ...now, machines: [...now.machines, ...[...(elsewhere ? ['studio', 'laptop'] : []), ...gone].map((name) => ({ name, online: !gone.includes(name), waiting: 0, running: 0, failed: 0 }))] } })
  })
  // One other machine says what it runs; the rest do not answer.
  let says = ''
  await p.route('**/client/machines/*/services', (r) => {
    const name = new URL(r.request().url()).pathname.split('/')[3]!
    asked.push(`look ${name}`)
    return elsewhere && (says ||= name) === name ? r.fulfill({ json: { services: elsewhere } }) : r.fulfill({ status: 409, json: { error: 'offline' } })
  })
  if (programs) await p.route('**/client/services/programs', (r) => r.fulfill({ json: { programs } }))
  await p.route('**/client/services/*/*', (r) => {
    const [unit, verb] = new URL(r.request().url()).pathname.split('/').slice(3).map(decodeURIComponent) as [string, string]
    if (verb === 'log') { asked.push(`log ${unit}`); const lines = log?.(); return lines ? r.fulfill({ json: { lines } }) : r.fulfill({ status: 502, json: { error: 'The log was not read' } }) }
    if (r.request().method() === 'GET') return r.fulfill({ json: { events: history(unit), usage: { memory: null, cpu: unit === 'shop-api.service' ? 0.034 : 0 } } })
    if (unit === 'programs') {
      const { ids } = r.request().postDataJSON() as { ids: string[] }
      asked.push(`stop ${ids.join(' ')}`)
      if (fail) return r.fulfill({ status: 500, json: { error: fail } })
      programs = programs!.filter((x) => !ids.includes(x.id) || left.includes(x.id))
      return r.fulfill({ json: { results: ids.map((id) => (left.includes(id) ? 'left' : 'stopped')), programs } })
    }
    asked.push(`${verb} ${unit}`)
    if (fail) return r.fulfill({ status: 500, json: { error: fail } })
    const at = Date.now(), was = list.find((s) => s.unit === unit)!
    if (verb === 'clear') list = list.filter((s) => s.unit !== unit)
    if (verb === 'restart') list = list.map((s) => (s.unit === unit ? { ...s, status: 'running', restarts: 0, lastRun: null, since: new Date(at + 1000).toISOString() } : s))
    if (verb === 'start') list = list.map((s) => (s.unit === unit ? { ...s, status: 'failed', lastRun: { at: new Date(at + 900).toISOString(), ok: false, error: 'the basket is empty after a reload' } } : s))
    return r.fulfill({ json: { services: list, outcome: { unit, verb, at, status: 'running', stopped: verb === 'restart' ? new Date(at).toISOString() : null, since: verb === 'clear' ? null : new Date(at + 1000).toISOString(), ran: verb === 'restart' && was.status === 'running' ? at - Date.parse(was.since!) : null } } })
  })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (size === 'phone') await p.locator('.chat-header .menu').first().tap()
  await openDashboardTab(p, 'Services', size === 'phone')
  await panel(p).locator('.service-row').first().waitFor()
  return { p, asked }
}

test.skipIf(!ready)('what is broken stands first with its reason; the rest is folded by project with the memory it holds', async () => {
  const { p } = await open()
  try {
    expect(await panel(p).locator('.service-broken .service-line').evaluateAll((all) => all.map((el) => el.textContent))).toEqual(['price-feedcrashed 14 times', 'site-nightlyfailed 18 h ago', 'bench-h102one-off, failed 9 days ago'])
    expect(await panel(p).locator('.service-why').allInnerTexts()).toEqual(['connect ECONNREFUSED 127.0.0.1:5432', 'the search page keeps its filter after Back'])
    expect(await words(panel(p).locator('.service-head').first())).toBe('Failed 3')
    expect(await words(panel(p).locator('.service-head').last())).toBe('On Workstation 11 3.1 GB of 62 GB')
    // The most memory first; what no project claims, last.
    expect((await panel(p).locator('.service-project').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())).toEqual(['speech 3 2.2 GB', 'shop 4 673 MB', 'trading 2 179 MB', 'Other 2 35 MB'])
    expect(await panel(p).locator('.service-hold').count()).toBe(0)
    const shop = panel(p).getByRole('button', { name: /^shop / })
    await shop.click()
    expect(await shop.getAttribute('aria-expanded')).toBe('true')
    // Running ones, then what stopped.
    expect(await panel(p).locator('.service-hold .service-line > b').allInnerTexts()).toEqual(['shop-api', 'shop-web', LONG, 'shop-preview'])
    // Opened stays opened, on this device.
    await p.reload()
    await openDashboardTab(p, 'Services')
    await row(p, 'shop-api').waitFor()
    // One line each, whatever the name's length.
    const heights = await panel(p).locator('.service-hold').evaluateAll((all) => all.map((el) => Math.round(el.getBoundingClientRect().height)))
    expect(new Set(heights).size).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a few services stand open, and an older hub offers no Clear', async () => {
  const { p } = await open({ services: fleet('').filter((s) => /shop-web|stt|bench/.test(s.unit)), host: null })
  try {
    expect(await panel(p).locator('.service-hold .service-line > b').allInnerTexts()).toEqual(['stt', 'shop-web'])
    expect(await words(panel(p).locator('.service-head').last())).toBe('Running and scheduled 2 1.7 GB')
    expect(await broken(p, 'bench-h102').getByRole('button', { name: 'Clear' }).count()).toBe(0)
    expect(await broken(p, 'bench-h102').getByRole('button', { name: 'Ask agent' }).count()).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a search and the counts narrow the list, whatever is folded', async () => {
  const { p } = await open()
  try {
    const shown = () => panel(p).locator('.service-line > b').allInnerTexts()
    const count = (name: string) => panel(p).getByRole('button', { name, exact: true })
    expect((await panel(p).locator('.filter-chip').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())).toEqual(['3 failed', '2 scheduled', '1 stopped'])
    const search = panel(p).getByRole('textbox', { name: 'Find a service' })
    // By name, description, project, and the agent's thread.
    await search.fill('voice')
    await expect.poll(shown).toEqual(['stt', 'tts'])
    await search.fill('SPEECH')
    await expect.poll(shown).toEqual(['stt', 'tts', 'speech-tidy'])
    await search.fill(f.demo.thread.name)
    await expect.poll(shown).toEqual(['price-feed', 'site-nightly', 'shop-api'])
    await search.fill('nothing like it')
    await panel(p).getByText('No service matches').waitFor()
    // Escape empties the search and leaves the panel open.
    await search.press('Escape')
    expect(await search.inputValue()).toBe('')
    await panel(p).locator('.service-project').first().waitFor()
    // A job that failed is still a job.
    await count('2 scheduled').click()
    await expect.poll(shown).toEqual(['site-nightly', 'speech-tidy'])
    expect(await count('2 scheduled').getAttribute('aria-pressed')).toBe('true')
    await count('3 failed').click()
    await expect.poll(shown).toEqual(['price-feed', 'site-nightly', 'bench-h102'])
    await count('3 failed').click()
    await panel(p).locator('.service-project').first().waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('Restart from the list asks first, and the service says what it did', async () => {
  const { p, asked } = await open()
  try {
    await broken(p, 'price-feed').getByRole('button', { name: 'Restart: price-feed' }).click()
    const question = p.locator('.sheet-layer')
    expect(await words(question.locator('.sheet-head'))).toBe('Restart price-feed? It keeps crashing.')
    expect(asked).toEqual([])
    await question.getByRole('button', { name: 'Restart' }).click()
    const done = panel(p).locator('.service-outcome')
    await done.waitFor()
    expect(asked).toEqual(['restart price-feed.service'])
    expect(await words(done)).toMatch(/^Restarted\. Stopped \d\d:\d\d:\d\d, up again \d\d:\d\d:\d\d\.$/)
    expect(await panel(p).locator('.service-title b').innerText()).toBe('price-feed')
    // Another service does not say it.
    await panel(p).getByRole('button', { name: 'All services' }).click()
    await panel(p).getByRole('button', { name: /^shop / }).click()
    await row(p, 'shop-api').locator('.service-row').click()
    await panel(p).locator('.service-facts').waitFor()
    expect(await done.count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a run that fails again says so, with why', async () => {
  const { p, asked } = await open()
  try {
    await broken(p, 'site-nightly').getByRole('button', { name: 'Run now: site-nightly' }).click()
    await p.locator('.sheet-layer').getByRole('button', { name: 'Run now' }).click()
    const done = panel(p).locator('.service-outcome.bad')
    await done.waitFor()
    expect(asked).toEqual(['start site-nightly.service'])
    expect(await words(done)).toBe('It ran and failed. the basket is empty after a reload')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('Clear takes a one-off that failed off the list; one that is not cleared says so and stays', async () => {
  const { p, asked } = await open()
  try {
    await broken(p, 'bench-h102').getByRole('button', { name: 'Clear' }).click()
    const question = p.locator('.sheet-layer')
    expect(await words(question.locator('.sheet-head'))).toBe('Clear bench-h102? Only takes it off this list.')
    await question.getByRole('button', { name: 'Clear' }).click()
    await broken(p, 'bench-h102').waitFor({ state: 'detached' })
    // The question went with the row it was about, and does not come back.
    await question.waitFor({ state: 'detached' })
    expect(asked).toEqual(['clear bench-h102.service'])
    expect(await panel(p).locator('.service-broken').count()).toBe(2)
  } finally { await p.context().close() }
  const no = await open({ fail: 'systemd said no' })
  try {
    await broken(no.p, 'bench-h102').getByRole('button', { name: 'Clear' }).click()
    await no.p.locator('.sheet-layer').getByRole('button', { name: 'Clear' }).click()
    await no.p.getByText('bench-h102 was not cleared', { exact: true }).waitFor()
    expect(await broken(no.p, 'bench-h102').count()).toBe(1)
  } finally { await no.p.context().close() }
}, 60_000)

test.skipIf(!ready)('Ask agent holds what is wrong and where its log is, for the thread that looks after it', async () => {
  const { p } = await open()
  try {
    await broken(p, 'price-feed').getByRole('button', { name: 'Ask agent' }).click()
    const card = p.getByRole('dialog', { name: 'Ask an agent' })
    expect(await card.locator('.ask-to b').innerText()).toBe(f.demo.thread.name)
    expect(await card.getByRole('textbox', { name: 'Message' }).inputValue()).toBe('price-feed keeps crashing, 14 times so far: \u201cconnect ECONNREFUSED 127.0.0.1:5432\u201d. Find the cause and fix it, then check that it stays up.')
    expect(await card.locator('.ask-read').innerText()).toBe('Its log: journalctl --user -u price-feed.service -n 200')
    await p.keyboard.press('Escape')
    // One nobody claims asks which agent first.
    await panel(p).getByRole('button', { name: /^Other / }).click()
    await row(p, 'disk-watch').hover()
    await row(p, 'disk-watch').getByRole('button', { name: 'Ask agent about disk-watch' }).click()
    await card.getByRole('textbox', { name: 'Find a thread' }).waitFor()
  } finally { await p.context().close() }
}, 60_000)

// A phone's sheet passes its place by a fortieth of its height and settles back, as Discord's: its colour goes on under it.
test.skipIf(!ready)('phone: nothing shows under a sheet as it passes its place on the way up', async () => {
  const { p } = await open({ size: 'phone' })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await p.evaluate(() => new MutationObserver(() => { for (const a of document.querySelector('.sheet-layer')?.getAnimations({ subtree: true }) ?? []) a.pause() }).observe(document.body, { childList: true, subtree: true }))
    await broken(p, 'price-feed').getByRole('button', { name: 'Ask agent' }).click()
    const sheet = p.locator('.sheet-layer.phone .ask-sheet')
    await sheet.waitFor()
    // Held where it stands highest.
    const over = await sheet.evaluate((el) => {
      const all = el.closest('.sheet-layer')!.getAnimations({ subtree: true })
      let best = 0, high = 0
      for (let t = 150; t < 350; t += 5) {
        for (const a of all) a.currentTime = t
        const gap = innerHeight - el.getBoundingClientRect().bottom
        if (gap > high) [best, high] = [t, gap]
      }
      for (const a of all) a.currentTime = best
      return high
    })
    expect(over).toBeGreaterThan(4)
    const { width, height } = p.viewportSize()!
    const foot = (await p.screenshot({ clip: { x: width / 2, y: height - 40, width: 1, height: 40 } })).toString('base64')
    const colours = await p.evaluate(async (png) => {
      const img = new Image()
      img.src = `data:image/png;base64,${png}`
      await img.decode()
      const canvas = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height }), c = canvas.getContext('2d')!
      c.drawImage(img, 0, 0)
      return [...new Set(Array.from({ length: img.height }, (_, y) => [...c.getImageData(0, y, 1, 1).data].join()))]
    }, foot)
    // One colour. Where the card's edge falls between two pixels an engine may round it by one of 255.
    const [first, ...rest] = colours.map((c) => c.split(',').map(Number))
    for (const other of rest) expect(Math.max(...other.map((v, i) => Math.abs(v - first![i]!))), `${over} px over the foot of the screen: ${colours.join(' and ')}`).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('one service: what it takes, how often it crashed, how old its version is', async () => {
  const { p } = await open()
  try {
    await panel(p).getByRole('button', { name: /^shop / }).click()
    await row(p, 'shop-api').locator('.service-row').click()
    const facts = panel(p).locator('.service-facts > div')
    await expect.poll(() => facts.count()).toBe(4)
    expect((await facts.allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())).toEqual(['Memory 412 MB', 'CPU 3%', 'Crashes, 7 days 2', 'Version, 2 h ago a41f9c2'])
    expect(await words(panel(p).locator('.service-title'))).toBe('shop-api up 4d')
    expect((await panel(p).locator('.service-actions button').allInnerTexts()).map((t) => t.trim())).toEqual(['Restart', 'Stop', 'Ask agent'])
    expect(await words(panel(p).locator('.service-agent:not(.service-log-row)'))).toBe(f.demo.thread.name)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a history says each thing once: one version for a run, and First seen only the first time', async () => {
  const { p } = await open()
  try {
    await panel(p).getByRole('button', { name: /^Other / }).click()
    await row(p, 'disk-watch').locator('.service-row').click()
    const lines = panel(p).locator('.history li > span:last-child')
    await expect.poll(async () => (await lines.allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())).toEqual(['Seen again · running', 'New version · a → b', 'Removed', 'First seen · running'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready || engine === 'webkit')('phone: what is broken has its actions under it, and holding a row gives the rest', async () => {
  const { p, asked } = await open({ size: 'phone', theme: 'dark' })
  try {
    const does = broken(p, 'price-feed').locator('.service-does button')
    expect((await does.allInnerTexts()).map((t) => t.trim()).sort()).toEqual(['Ask agent', 'Restart'])
    for (const b of await does.all()) expect((await b.boundingBox())!.height).toBe(32)
    await panel(p).getByRole('button', { name: /^shop / }).tap()
    const it = row(p, 'shop-web')
    await it.scrollIntoViewIfNeeded()
    const box = (await it.boundingBox())!
    expect(box.height).toBeGreaterThanOrEqual(44)
    // Nothing is wider than the sheet.
    expect(await panel(p).locator('.services-list').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    const touch = await p.context().newCDPSession(p)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 120, y: box.y + 20 }] })
    const sheet = p.locator('.sheet-layer .sheet-item')
    await sheet.first().waitFor()
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    expect((await sheet.allInnerTexts()).map((t) => t.trim())).toEqual(['Restart', 'Ask Agent', 'Stop'])
    await sheet.filter({ hasText: 'Stop' }).tap()
    await p.locator('.sheet-layer .sheet-head', { hasText: 'Stop shop-web?' }).waitFor()
    expect(asked).toEqual([])
    await p.goBack()
    await p.locator('.sheet-layer').waitFor({ state: 'detached' })
    // The message to the agent stands whole in the phone's width, however long the thread's name.
    await does.filter({ hasText: 'Ask agent' }).tap()
    const card = p.locator('.ask-sheet')
    await card.getByRole('button', { name: 'Send' }).waitFor()
    expect(await card.evaluate((el) => [...el.querySelectorAll('button, textarea')].filter((x) => x.getBoundingClientRect().right > el.getBoundingClientRect().right - 8).length)).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

// What agents left running by hand: two threads' own, one of them closed since, and one of a thread he cannot see.
async function leftRunning(): Promise<StartedProgram[]> {
  const closed = f.demo.kimaki.threads.cache.find((t) => t.name === 'Shop pictures') ?? await f.demo.kimaki.threads.create({ name: 'Shop pictures', autoArchiveDuration: 10080 })
  if (!closed.archived) await closed.setArchived(true)
  const it = (id: string, name: string, thread: string | null, age: number, more: Partial<StartedProgram> = {}): StartedProgram => ({ id, name, thread, age, memory: 40 * MB, port: null, stops: true, ...more })
  return [
    it('a', 'http-server', f.demo.thread.id, 3 * 86_400, { port: 5188 }), it('b', 'vite', closed.id, 2 * 86_400, { port: 4183, memory: 300 * MB }),
    it('c', 'Shell command', f.demo.thread.id, 7200), it('d', 'Shell command', f.demo.thread.id, 5400), it('e', 'train.py', '999999999999999999', 3600, { memory: 2.1 * GB }),
    it('f', 'rsync', null, 1800, { stops: false }), it('g', 'watch.py', f.demo.thread.id, 900), it('h', 'ffmpeg', f.demo.thread.id, 700),
  ]
}
const group = (p: Page) => panel(p).locator('.service-row.started')

test.skipIf(!ready || stills)('started by agents: the last group, what a closed thread left first, one row for several of a kind', async () => {
  const { p } = await open({ programs: await leftRunning() })
  try {
    await expect.poll(() => group(p).count()).toBe(5)
    expect(await words(group(p).nth(0))).toBe('vite port 4183 · 2d Closed thread · Shop pictures 300 MB')
    expect(await group(p).nth(0).getByRole('img').getAttribute('aria-label')).toBe('Left running')
    expect(await words(group(p).nth(1))).toMatch(/^http-server port 5188 · 3d .* 40 MB$/)
    expect(await words(group(p).nth(2))).toMatch(/^Shell command 2× · 2h .* 80 MB$/)
    expect(await words(group(p).nth(3))).toBe('train.py 1h A thread that is not in your list 2.1 GB')
    // One of a thread he does not have opens nothing.
    expect(await group(p).nth(3).isDisabled()).toBe(true)
    // The last of the list, and the rest behind its own filter.
    expect(await panel(p).locator('.service-head').last().innerText()).toMatch(/^Started by agents/)
    await panel(p).getByRole('button', { name: 'Show all 7' }).click()
    await expect.poll(() => group(p).count()).toBe(7)
    expect(await panel(p).locator('.service-row:not(.started)').count()).toBe(0)
    expect(await panel(p).getByRole('button', { name: '7 by agents' }).getAttribute('aria-pressed')).toBe('true')
    await panel(p).getByRole('button', { name: '7 by agents' }).click()
    // A search finds one by its name or its port.
    await panel(p).getByLabel('Find a service').fill('4183')
    await expect.poll(async () => [await group(p).count(), await panel(p).locator('.service-row').count()]).toEqual([1, 1])
    // Its thread is asked.
    await group(p).hover()
    await panel(p).getByRole('button', { name: 'Ask agent about vite' }).click()
    const ask = p.getByRole('dialog', { name: 'Ask an agent' })
    // Its thread is closed, so he picks who is asked.
    await ask.getByRole('option').first().click()
    expect(await ask.getByRole('textbox', { name: 'Message' }).inputValue()).toBe('vite on port 4183, started in “Shop pictures”, still runs after 2 days. If nothing needs it any more, stop it.')
    await p.keyboard.press('Escape')
    await ask.waitFor({ state: 'detached' })
    await panel(p).getByLabel('Find a service').fill('http-server')
    await group(p).hover()
    await panel(p).getByRole('button', { name: 'Ask agent about http-server' }).click()
    expect(await ask.locator('.ask-to b').innerText()).toBe(f.demo.thread.name)
    expect(await ask.getByRole('textbox', { name: 'Message' }).inputValue()).toBe('http-server on port 5188 from this thread still runs after 3 days. If nothing needs it any more, stop it.')
    await p.keyboard.press('Escape')
    await ask.waitFor({ state: 'detached' })
    await group(p).click()
    await expect.poll(() => p.url()).toContain(f.demo.thread.id)
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${size}: started by agents: Stop says what it is and whose before it stops it; what is not for the app is only asked about`, async () => {
  const { p, asked } = await open({ size, programs: await leftRunning(), left: ['d'] })
  const layer = p.locator('.sheet-layer')
  const act = async (name: string, action: string) => {
    const it = group(p).filter({ hasText: name })
    await it.scrollIntoViewIfNeeded()
    if (size === 'desktop') { await it.hover(); await panel(p).getByRole('button', { name: `${action} ${name}`, exact: true }).click() }
    else { await it.dispatchEvent('contextmenu'); await layer.locator('.sheet-item', { hasText: action }).tap() }
  }
  const stop = async (title: string, says: string) => {
    await layer.locator('.sheet-head', { hasText: title }).waitFor()
    expect(await words(layer.locator('.sheet-head').last())).toBe(`${title} ${says}`)
    if (stills && title.includes('vite')) await still(p, `services-stop-${size}`)
    await layer.locator('.sheet-answer', { hasText: 'Stop' }).last().click()
    await layer.waitFor({ state: 'detached' })
  }
  try {
    await expect.poll(() => group(p).count()).toBe(5)
    await act('vite', 'Stop')
    expect(asked).toEqual([])
    await stop('Stop vite?', 'Started in “Shop pictures”, closed since. Up for 2 days, on port 4183.')
    await expect.poll(() => group(p).filter({ hasText: 'vite' }).count()).toBe(0)
    await p.getByText('vite stopped', { exact: true }).waitFor()
    // Several of a kind are one row and one question; what stays is said and stays listed.
    await act('Shell command', 'Stop')
    await stop('Stop 2 × Shell command?', `Started in “${f.demo.thread.name}”. Up for 2 hours.`)
    await p.getByText('Shell command did not stop').waitFor()
    await expect.poll(() => words(group(p).filter({ hasText: 'Shell command' }))).not.toContain('2×')
    expect(asked).toEqual(['stop b', 'stop c d'])
    if (size === 'desktop') {
      await panel(p).getByLabel('Find a service').fill('rsync')
      await group(p).filter({ hasText: 'rsync' }).hover()
      await panel(p).getByRole('button', { name: 'Ask agent about rsync' }).waitFor()
      expect(await panel(p).getByRole('button', { name: 'Stop rsync' }).count()).toBe(0)
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('the hub, a bot and OpenCode are restarted from here, and not stopped', async () => {
  const { p } = await open({ services: [one('hub', { keeps: true, threads: [] }), one('stt')] })
  try {
    for (const [name, says] of [['hub', ['Restart']], ['stt', ['Restart', 'Stop']]] as const) {
      await row(p, name).locator('.service-row').click()
      await panel(p).locator('.service-actions').waitFor()
      expect((await panel(p).locator('.service-actions > .button:not(.ask-agent)').allInnerTexts()).map((t) => t.trim())).toEqual(says)
      await panel(p).getByRole('button', { name: 'All services' }).click()
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready || stills)('started by agents: six stand whole, a button for one more is not offered', async () => {
  const { p } = await open({ programs: (await leftRunning()).filter((x) => x.id !== 'h') })
  try {
    await expect.poll(() => group(p).count()).toBe(6)
    expect(await panel(p).getByRole('button', { name: /^Show all/ }).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const) for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!stills)(`stills: Started by agents, ${size}, ${theme}`, async () => {
    const { p } = await open({ size, theme, programs: await leftRunning() })
    try {
      await group(p).last().scrollIntoViewIfNeeded()
      await still(p, `services-agents-${size}-${theme}`)
    } finally { await p.context().close() }
  }, 60_000)

for (const theme of ['vocorum', 'dark', 'light'] as const) for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!stills)(`stills: Services, ${size}, ${theme}`, async () => {
    const { p } = await open({ size, theme })
    const press = (l: ReturnType<Page['locator']>) => (size === 'phone' ? l.tap() : l.click())
    try {
      await still(p, `services-list-${size}-${theme}`)
      await press(panel(p).getByRole('button', { name: /^shop / }))
      const it = row(p, 'shop-api')
      await it.scrollIntoViewIfNeeded()
      if (size === 'desktop') {
        const b = (await it.boundingBox())!, at = { x: b.x + 200, y: b.y + 17 }
        await p.mouse.move(at.x, at.y)
        await still(p, `services-hover-${size}-${theme}`, undefined, { pointer: at })
      } else await still(p, `services-open-${size}-${theme}`)
      await press(it.locator('.service-row'))
      await press(panel(p).locator('.service-actions').getByRole('button', { name: 'Restart' }))
      await p.locator('.sheet-layer .sheet-item').first().waitFor()
      await still(p, `services-question-${size}-${theme}`)
      await press(p.locator('.sheet-layer').getByRole('button', { name: 'Restart' }))
      await panel(p).locator('.service-outcome').waitFor()
      await still(p, `services-one-${size}-${theme}`)
      await press(panel(p).getByRole('button', { name: 'All services' }))
      await press(broken(p, 'price-feed').getByRole('button', { name: 'Ask agent' }))
      await p.getByRole('dialog', { name: 'Ask an agent' }).waitFor()
      await still(p, `services-ask-${size}-${theme}`)
    } finally { await p.context().close() }
  }, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${size}: a service's own log opens from its page, with what repeats folded, and Back is the service`, async () => {
  const at = Date.now() - HOUR
  let lines: LogLine[] | null = [
    { at, level: 'info', text: 'listening on 8787' },
    ...Array.from({ length: 40 }, (_, i): LogLine => ({ at: at + i * 1000, level: 'info', text: `GET /orders ${200 + i} ms` })),
    { at: at + 60_000, level: 'warn', text: 'the stock table took 4100 ms' },
    { at: at + 70_000, level: 'error', text: 'Error: connect ECONNREFUSED 127.0.0.1:5432 while the order 1042 of the shop was written to its table' },
    { at: at + 71_000, level: 'info', text: 'API_KEY=[redacted] read from the environment' },
  ]
  const { p, asked } = await open({ size, log: () => lines })
  try {
    await panel(p).getByRole('textbox', { name: 'Find a service' }).fill('shop-api')
    await panel(p).locator('.service-row').first().click()
    await panel(p).getByRole('button', { name: 'Log', exact: true }).waitFor()
    if (stills) await still(p, `service-page-${size}`)
    await panel(p).getByRole('button', { name: 'Log', exact: true }).click()
    const rows = panel(p).locator('.log-row')
    await expect.poll(() => rows.count()).toBe(5)
    if (stills) await still(p, `service-log-${size}`)
    expect(asked).toEqual(['log shop-api.service'])
    // One program: no machines to choose from, and none named on a line.
    expect(await panel(p).locator('.log-sources, .log-source').count()).toBe(0)
    expect(await panel(p).locator('.panel-here-name').innerText()).toBe('shop-api: log')
    // The lines alone scroll, inside the panel.
    const box = await panel(p).locator('.db-log-body').boundingBox(), whole = await panel(p).boundingBox()
    expect(box!.y + box!.height).toBeLessThanOrEqual(whole!.y + whole!.height)
    // A picked line goes to the agent that looks after it, with where the rest is.
    await rows.filter({ hasText: 'ECONNREFUSED' }).locator('.log-text').click()
    expect(await words(panel(p).locator('.log-picked-words'))).toMatch(/^1 line \d\d:\d\d:\d\d$/)
    await panel(p).locator('.log-picked').getByRole('button', { name: 'Ask agent' }).click()
    expect(await p.locator('.ask-form textarea').inputValue()).toMatch(/^From the log of shop-api:\n```\n\d\d:\d\d:\d\d Error: connect/)
    expect(await p.locator('.ask-form').innerText()).toContain('journalctl --user -u shop-api.service')
    await p.keyboard.press('Escape')
    await panel(p).getByRole('button', { name: 'shop-api', exact: true }).click()
    await panel(p).locator('.service-facts').waitFor()
    // A log that is not read says so in a line, and the page stays.
    lines = null
    await panel(p).getByRole('button', { name: 'Log', exact: true }).click()
    await panel(p).getByText("Couldn't load the log.").waitFor()
    lines = [{ at: Date.now(), level: 'info', text: 'back again' }]
    await panel(p).getByRole('button', { name: 'Retry' })[size === 'phone' ? 'tap' : 'click']()
    await panel(p).getByText('back again').waitFor()
    if (stills) await still(p, `service-log-none-${size}`)
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${size}: what another machine runs is there to look at, what is broken first, and an agent can be asked`, async () => {
  const far = (name: string, more: Partial<MachineService> = {}): MachineService => ({ unit: `${name}.service`, description: '', status: 'running', since: ago(3 * HOUR), memory: 40 * MB, restarts: 0, error: null, ...more })
  const { p } = await open({ size, elsewhere: [
    far('photo-index', { description: 'Finds what is in a picture', memory: 2.1 * GB }), far('backup', { description: 'Copies the notes at night', status: 'waiting', memory: null }),
    far('old-site', { status: 'stopped', since: null, memory: null }), far('tuner', { memory: 90 * MB }), far('queue', { memory: 80 * MB }), far('cache', { memory: 70 * MB }), far('mailer', { memory: 60 * MB }),
    far('render-farm', { status: 'restarting', restarts: 6, error: 'No space left on device', memory: null, description: 'Films' }),
  ] })
  try {
    // The others give no answer, which is said below it.
    const head = panel(p).locator('.service-elsewhere:has(.db-card) .service-head')
    await expect.poll(() => words(head)).toMatch(/^On \S.* 8 2\.4 GB$/)
    const name = (await words(head)).match(/^On (.*) 8 2/)![1]!
    const rows = head.locator('xpath=following-sibling::*[1]').locator('.service-hold')
    expect(await rows.locator('b').allInnerTexts()).toEqual(['render-farm', 'photo-index', 'tuner', 'queue', 'cache'])
    expect(await words(rows.first())).toContain('crashed 6 times Films No space left on device')
    await head.scrollIntoViewIfNeeded()
    if (stills) { await rows.last().scrollIntoViewIfNeeded(); await still(p, `services-elsewhere-${size}`) }
    // Asking is all there is.
    if (size === 'desktop') { await rows.first().hover(); expect(await rows.first().getByRole('button').count()).toBe(1); await rows.first().getByRole('button', { name: 'Ask agent about render-farm' }).click() }
    else { await rows.first().dispatchEvent('contextmenu'); const items = p.locator('.sheet-layer .sheet-item'); await items.first().waitFor(); expect((await items.allInnerTexts()).map((t) => t.trim())).toEqual(['Ask Agent']); await items.first().tap() }
    const ask = p.getByRole('dialog', { name: 'Ask an agent' })
    // No thread looks after it here, so he picks who is asked.
    await ask.getByRole('option').first().click()
    expect(await ask.getByRole('textbox', { name: 'Message' }).inputValue()).toBe(`render-farm on ${name} keeps crashing: No space left on device. Find the cause and fix it.`)
    await p.keyboard.press('Escape')
    await ask.waitFor({ state: 'detached' })
    await panel(p).getByRole('button', { name: 'Show all 8' }).click()
    expect(await rows.count()).toBe(8)
    expect(await rows.last().locator('b').innerText()).toBe('old-site')
    await panel(p).getByRole('textbox', { name: 'Find a service' }).fill('photo')
    await expect.poll(() => panel(p).locator('.service-hold b').allTextContents()).toEqual(['photo-index'])
    expect(await panel(p).locator('.services-list').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a link to a computer that is off says for which one it waits, and is not counted as failed', async () => {
  for (const size of ['desktop', 'phone'] as const) {
    const link = one('speech-link', { status: 'waiting', sub: 'awaits', awaits: 'studio mac', restarts: 465, pid: null, since: ago(4 * HOUR), description: 'Voice notes to text on the Mac: 127.0.0.1:9003 over SSH' })
    const { p } = await open({ size, services: [link, ...fleet('').filter((s) => /shop-web|stt/.test(s.unit))] })
    try {
      expect(await panel(p).locator('.service-broken').count()).toBe(0)
      const meta = row(p, 'speech-link').locator('.service-meta')
      expect(await meta.innerText()).toBe('waits for Studio mac')
      expect(await meta.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.getClientRects().length === 1)).toBe(true)
      expect(await panel(p).innerText()).not.toMatch(/failed|crash/i)
      if (stills) await still(p, `link-list-${size}`)
      await row(p, 'speech-link').locator('.service-row').click()
      await panel(p).locator('.service-detail').waitFor()
      expect(await words(panel(p).locator('.service-title'))).toBe('speech-link waits for Studio mac')
      if (stills) await still(p, `link-page-${size}`)
    } finally { await p.context().close() }
  }
}, 90_000)

test.skipIf(!ready)('a computer that is off is named, last, and only where the whole list stands', async () => {
  for (const size of ['desktop', 'phone'] as const) {
    const { p, asked } = await open({ size, gone: ['studio mac'] })
    try {
      const last = panel(p).locator('.service-head').last()
      await expect.poll(() => words(last)).toBe('On Studio mac Offline')
      expect(asked.filter((a) => a.includes('studio'))).toEqual([])
      if (stills) { await last.scrollIntoViewIfNeeded(); await still(p, `off-${size}`) }
      await panel(p).getByRole('textbox', { name: 'Find a service' }).fill('shop')
      await expect.poll(() => panel(p).locator('.service-head').count()).toBe(0)
    } finally { await p.context().close() }
  }
}, 90_000)
