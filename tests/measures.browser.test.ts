// The one scale of how full something is (web/src/styles/68-measures.css): the parts themselves in every theme, and two pages of them.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MeasureBar, Spark, type Measure } from '../web/src/Measure.tsx'
import { UsageBar, UsageRing } from '../web/src/UsageBar.tsx'
import { openDashboardTab } from './dashboard-tab.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'
import { paintedFrames } from './painted-frames.ts'
import { apart, scaleOf, themeFile } from './scale-kit.ts'
import { about, levelOf, picture, says, seenIn } from './scale-page-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const H = 3_600_000
const machine = (name: string, cpu: number, mem: number, disk: number) => ({ name, cpu: [cpu, cpu], mem: { used: mem * 1e9, total: 100e9 }, disk: { used: disk * 1e9, total: 100e9 }, at: Date.now() })
const limit = (id: string, label: string, used: number, hours: number) => ({ id, label, used, window: hours * H, resets_at: Date.now() + H })
const login = (who: string, ...limits: object[]) => ({ id: `claude:${who}`, provider: 'Claude', kind: 'plan', name: 'Max', account: `${who}@example.test`, status: 'ok', active: true, active_on: ['studio'], machines: ['studio'], limits, threads: [], read_at: Date.now() })
const key = (name: string, month: number) => ({ id: `or:${name}`, provider: 'OpenRouter', kind: 'key', name, status: 'ok', active: false, machines: ['studio'], limits: [], spend: { today: 1, month }, spend_limit: { month: 50 }, threads: [], read_at: Date.now() })

/** Each of them, the fullest first: how much it is, and what its colour says of that. */
const read = async (all: Locator) => {
  const out: Array<[number, number | 'white']> = []
  for (const one of await all.all()) out.push([Math.round(await one.locator('i').evaluate((el) => Number(getComputedStyle(el).getPropertyValue('--part'))) * 100), await says(one)])
  return out.sort(([a], [b]) => b - a)
}
const asFull = (...all: number[]) => all.map((percent) => [percent, expect.toSatisfy(about(percent), `the colour of ${percent}%`)])

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: on Machines and on Usage each bar has the colour of how full it is`, async () => {
  const p: Page = await f.page(size)
  await rewriteState(p, (s) => ({ ...s, features: [...new Set([...(s.features ?? []), 'machine-stats', 'plan-usage'])], machines: ['studio', 'laptop', 'shed'], hub_owner: true }))
  await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines: ['studio', 'laptop', 'shed'].map((name) => ({ name, online: true, waiting: 0, running: 0, failed: 0 })), sessions: [], server_time_ms: Date.now() } }))
  await p.route('**/client/machines/live', (r) => r.fulfill({ json: { machines: [machine('studio', 74, 40, 2), machine('laptop', 75, 89, 74), machine('shed', 90, 0, 97)] } }))
  await p.route('**/client/usage/plans', (r) => r.fulfill({ json: { accounts: [
    login('casey', limit('five_hour', '5-hour limit', 12, 5), limit('seven_day', 'Weekly limit', 79, 168)), login('robin', limit('day', 'Daily limit', 9, 24)), login('sasha', limit('seven_day', 'Weekly limit', 80, 168)),
    login('jamie', limit('five_hour', '5-hour limit', 100, 5)), key('Shop key', 18), key('Test key', 41), key('Old key', 60),
  ] } }))
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    if (size === 'phone') await p.locator('.chat-header .menu').first().tap()
    const panel = await openDashboardTab(p, 'Stats', size === 'phone')
    await panel.locator('.db-meter[role=meter]').nth(8).waitFor()
    // The line of a processor needs two readings.
    await expect.poll(() => panel.locator('.db-spark-line').count(), { timeout: 30_000 }).toBe(3)
    expect(await read(panel.locator('.measure-bar:not([data-none])'))).toEqual(asFull(97, 89, 74, 40, 2))
    await openDashboardTab(p, 'Usage', size === 'phone')
    await panel.locator('.db-account').nth(6).waitFor()
    expect(await read(panel.locator('.db-account .usage-bar'))).toEqual(asFull(100, 100, 82, 80, 79, 36, 9))
    await f.go(p, '#/x/usage')
    await p.locator('.pl-limit .usage-bar').nth(7).waitFor()
    expect(await read(p.locator('.pl-limit .usage-bar'))).toEqual(asFull(100, 100, 82, 80, 79, 36, 12, 9))
    expect(await p.locator('.usage-bar').evaluateAll((all) => [...new Set(all.map((el) => el.getBoundingClientRect().height))])).toEqual([6])
  } finally { await p.context().close() }
}, 90_000)

/** What is said beside the bars, by whose they are, and the colour it is said in. */
const words = (rows: Locator, name: string, said: string) => rows.evaluateAll((all, [name, said]) => Object.fromEntries(all.map((row) => {
  const el = row.querySelector(said!)!, text = el.textContent, is = getComputedStyle(el).color, probe = el.appendChild(document.createElement('i'))
  const token = ['--text-strong', '--text-muted', '--danger-text'].find((one) => { probe.style.color = `var(${one})`; return getComputedStyle(probe).color === is })
  probe.remove()
  return [row.querySelector(name!)?.textContent.replace('@example.test', '') ?? 'folded away', [text, token ?? is]]
})), [name, said] as const)
/** What is said on it in amber or in the green of the scale. */
const hued = (page: Locator) => page.evaluate((page) => {
  const probe = page.appendChild(document.createElement('i')), hues = ['--warn-text', '--warn', '--level-warn', '--level-ok'].map((one) => { probe.style.color = `var(${one})`; return getComputedStyle(probe).color })
  probe.remove()
  return [...page.querySelectorAll('*')].filter((el) => [...el.childNodes].some((one) => one.nodeType === 3 && one.textContent!.trim()) && hues.includes(getComputedStyle(el).color)).map((el) => el.textContent)
})
for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: the words beside a bar leave the colour to it: white is what cannot be used now, red what he has to mend`, async () => {
  const p: Page = await f.page(size), five = (used: number) => limit('five_hour', '5-hour limit', used, 5), until = Date.now() + 2 * H, [grey, white, red] = ['--text-muted', '--text-strong', '--danger-text']
  await rewriteState(p, (s) => ({ ...s, features: [...new Set([...(s.features ?? []), 'machine-stats', 'plan-usage'])], machines: ['studio'], hub_owner: true }))
  await p.route('**/client/usage/plans', (r) => r.fulfill({ json: { accounts: [
    login('casey', five(12)), login('jamie', five(86)), { ...login('noor', five(100)), status: 'limited', until, limited_by: { limit: '5-hour' } }, { ...login('sasha', five(20)), status: 'limited', until, limited_by: { model: 'opus' } },
    { ...login('robin', five(30)), status: 'login' }, { ...login('kim', five(30)), status: 'unreachable' }, { ...login('lee', five(30)), status: 'login', active: false, active_on: [] }, key('Shop key', 60), { ...key('Spare key', 1), status: 'credit' },
  ] } }))
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    if (size === 'phone') await p.locator('.chat-header .menu').first().tap()
    const panel = await openDashboardTab(p, 'Usage', size === 'phone')
    await panel.locator('.db-account').nth(8).waitFor()
    expect(await words(panel.locator('.db-account'), '.db-account-name', '.db-account-when')).toEqual({
      casey: [expect.stringMatching(/^\d/), grey], jamie: [expect.stringMatching(/^\d/), grey], noor: [expect.stringMatching(/^Back /), white], sasha: ['Opus limited', white], robin: ['Sign in again', red], kim: ['Not reachable', white],
      lee: ['Signed out', grey], 'Shop key': ['of $50', grey], 'Spare key': ['Out of credit', red],
    })
    expect(await hued(panel)).toEqual([])
    await f.go(p, '#/x/usage')
    const page = p.locator('.pl')
    await page.locator('.pl-away summary').click()
    await page.locator('.pl-account').nth(8).waitFor()
    expect(await words(page.locator('.pl-account'), '.pl-name', '.pl-state')).toEqual({
      casey: ['Fine', grey], jamie: ['Close', grey], noor: [expect.stringMatching(/^Limited until /), white], sasha: [expect.stringMatching(/^Opus limited until /), white], robin: ['Signed out', red], kim: ['Not reachable', white],
      'folded away': ['Signed out', grey], 'Shop key': ['', grey], 'Spare key': ['Out of credit', red],
    })
    expect(await words(page.locator('.pl-limit', { hasText: 'runs out about' }), '.pl-label', '.pl-at')).toEqual({ '5-hour limit': [expect.stringMatching(/^runs out about /), white] })
    expect(await hued(page)).toEqual([])
  } finally { await p.context().close() }
}, 90_000)

/** The parts as the app draws them, on a page of it with nothing else, in a theme. */
async function drawn(p: Page, theme: string | undefined, all: Record<string, ReactElement>) {
  await p.evaluate(([theme, html]) => {
    if (theme) document.documentElement.dataset['theme'] = theme
    else delete document.documentElement.dataset['theme']
    document.body.innerHTML = html!
  }, [theme, renderToStaticMarkup(h('div', { style: { position: 'fixed', inset: 0, padding: 20, display: 'grid', gridTemplateColumns: '300px', alignContent: 'start', gap: 8, background: 'var(--bg-2)' } }, Object.entries(all).map(([name, part]) => h('div', { key: name, 'data-part': name }, part))))] as const)
  return (name: string) => p.locator(`[data-part="${name}"] > *`)
}
const bar = (of: Measure, percent: number, late?: boolean) => h(MeasureBar, { of, part: percent / 100, ...(late && { late }) })
const THEMES = [undefined, 'dark', 'ash', 'onyx', 'light']

test.skipIf(!behaviour)('in every theme: green, over amber to red by how full it is, white where that says nothing, and one step is no jump from the next', async () => {
  const p = await f.page('desktop', {}, { scale: 2 })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    for (const theme of THEMES) {
      const { at, white } = scaleOf(themeFile(theme)), steps = Array.from({ length: 101 }, (_, i) => i)
      const part = await drawn(p, theme, {
        ...Object.fromEntries([30, 85, 97].flatMap((n) => [[`context ${n}`, bar('context', n)], [`week ${n}`, h(UsageBar, { measure: 'week', value: n })], [`ring ${n}`, h(UsageRing, { measure: 'context', value: n })]])),
        ...Object.fromEntries((['speed', 'first', 'cache', 'share'] as const).map((of) => [of, bar(of, 97)])),
        'late 88': bar('memory', 88, true), 'late 96': bar('memory', 96, true), 'late 100': bar('memory', 100, true),
        close: h(UsageBar, { measure: 'week', value: 20, tone: 'close' }), stopped: h(UsageBar, { measure: 'week', value: 40, tone: 'stopped' }), 'close at 90': h(UsageBar, { measure: 'week', value: 90, tone: 'close' }),
        ...Object.fromEntries([30, 80, 95].map((n) => [`line ${n}`, h('div', { 'data-measure': 'cpu' }, h(Spark, { values: [n, n] }))])), 'line of speed': h('div', { 'data-measure': 'speed' }, h(Spark, { values: [95, 95] })),
        scale: h('div', { style: { display: 'flex' } }, steps.map((n) => h('i', { key: n, 'data-measure': 'context', style: { flex: 'none', width: 2, height: 4, background: 'var(--hue)', '--part': n / 100 } }))),
      })
      const said: Record<string, unknown> = {}, colour = (percent: number) => expect.toSatisfy(about(percent), `the colour of ${percent}%`)
      for (const name of [...[30, 85, 97].flatMap((n) => [`context ${n}`, `week ${n}`, `ring ${n}`]), 'speed', 'first', 'cache', 'share', 'late 88', 'late 96', 'late 100', 'close', 'stopped', 'close at 90']) said[name] = await says(part(name))
      expect(said, theme).toEqual({
        ...Object.fromEntries([30, 85, 97].flatMap((n) => ['context', 'week', 'ring'].map((of) => [`${of} ${n}`, colour(n)]))),
        speed: 'white', first: 'white', cache: 'white', share: 'white', 'late 88': colour(30), 'late 96': colour(80), 'late 100': colour(100), close: colour(80), stopped: colour(100), 'close at 90': colour(90),
      })
      // A line's colour goes by height: a peak is seen as one. What is under it is as quiet as a bar's track.
      const bare = await picture(part('context 30')), track = bare.at(bare.width - 10, bare.height / 2)
      for (const [name, is] of [['line 30', at(0.3)], ['line 80', at(0.8)], ['line 95', at(0.95)], ['line of speed', white]] as const) {
        const line = part(name).locator('svg'), seen = await picture(line), high = 1 - Number(/\d+/.exec(name)?.[0] ?? 95) / 100
        expect(apart(seen.at(seen.width / 2, high * seen.height), is), `${theme}: ${name}`).toBeLessThan(0.04)
        expect(apart(seen.at(seen.width / 2, seen.height - 2), track), `${theme}: under ${name}`).toBeLessThan(0.01)
      }
      const scale = await picture(part('scale')), seen = steps.map((n) => scale.at(n * 4 + 2, 4))
      expect(Math.max(...seen.map((c, n) => apart(c, at(n / 100)))), `${theme}: as the sheet's numbers say`).toBeLessThan(0.01)
      expect(Math.max(...seen.slice(1).map((c, n) => apart(c, seen[n]!))), `${theme}: from one hundredth to the next`).toBeLessThan(0.025)
    }
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('a bar that fills up has the colour of how far it has come in every frame that is painted, and at rest none is', async () => {
  const p = await f.page({ width: 420, height: 120 }, {}, { motion: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const part = (await drawn(p, 'dark', { bar: bar('memory', 41) }))('bar')
    // The frames come as pictures that lose a little: a thick bar has colours that can be read in them.
    await p.addStyleTag({ content: '.measure-bar { height: 24px; border-radius: 12px }' })
    await p.waitForTimeout(500)
    const box = (await part.boundingBox())!, film = await paintedFrames(p)
    await p.waitForTimeout(500)
    const still = film.all.length
    await part.locator('i').evaluate((el) => (el as HTMLElement).style.setProperty('--part', '0.96'))
    await p.waitForTimeout(1200)
    const over = film.all.length
    await p.waitForTimeout(1000)
    await film.stop()
    expect(film.all.length - over, 'painted at rest').toBe(0)
    const way: Array<{ far: number; is: number | 'white' }> = []
    for (const { png } of film.all.slice(still)) {
      const { at } = await seenIn(png), y = box.y + box.height / 2, track = at(box.x + box.width - 6, y)
      const filled = Array.from({ length: Math.floor(box.width) }, (_, x) => x).filter((x) => apart(at(box.x + x, y), track) > 0.1).length
      way.push({ far: Math.round((filled / box.width) * 100), is: levelOf('dark', at(box.x + filled - 6, y), 0.08) })
    }
    expect(way.length, 'frames on the way').toBeGreaterThan(4)
    expect(way.filter(({ far, is }) => !about(far, 4)(is))).toEqual([])
    expect(way.map(({ far }) => far), 'from where it stood, on and on').toEqual(way.map(({ far }) => far).sort((a, b) => a - b))
    expect([way[0]!.far >= 40, way.at(-1)!.far]).toEqual([true, 96])
  } finally { await p.context().close() }
}, 60_000)
