// The line above the message box is the agent's (item 89): while an agent works or types in the
// thread, its words are whole on that line, and each long job running there is only its mark (a ring
// and its percent, or the amber warn mark when stalled) at the line's end, still a button to its card,
// with its full words as its name and its tooltip. With no agent at work, the jobs have the line and
// their words. The switch moves neither the line's height nor the message box. The same holds with
// the send strip on the line (its count stays at the right end). FOLD_SHOTS takes the stills.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold, type Size } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

// Long for an agent's name: with "is working · 12s" it takes most of a phone's line.
const NAME = 'Studio in the attic'

let f: Fold
let thread: ThreadChannel
let models: string
let build: string
let seq = 0

const fromBot = (route: string, method: string, body: unknown) =>
  fetch(`${f.origin}${route}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => [r.status, await r.text()] as const)
const put = (id: string, body: Record<string, unknown>) => fromBot(`/hub/jobs/${thread.id}/${id}`, 'PUT', body)

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  // The machine's agent goes by its Discord bot's name. Another account than the demo bot's, which
  // would make its threads Discord's (no send strip).
  await f.hub.mirror.machineBot('workstation', { discord_user_id: '100000000000000001', name: NAME })
  thread = await f.demo.kimaki.threads.create({ name: 'Fetch the weights and build' })
  // The two cards first, then a chat long enough that both are out of view at its end.
  models = (await thread.send('**Model downloads** · 151 of 304.5 GB · 49%')).id
  build = (await thread.send('**Release build** · running')).id
  await thread.send(Array.from({ length: 60 }, (_, i) => `Step ${i + 1} of the plan`).join('\n'))
  expect((await put('models', { label: 'Model downloads', value: 151, max: 304.5, unit: 'GB', detail: '4 of 8 files', message_id: models, state: 'running' }))[0]).toBe(200)
  expect((await put('build', { label: 'Release build', detail: 'linking', message_id: build }))[0]).toBe(200)
  expect((await put('build', { state: 'stalled' }))[0]).toBe(200)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

type App = { touch?: boolean; ios?: boolean }
const MODES: ReadonlyArray<readonly [string, App]> = [['a phone browser', { touch: true }], ['the phone app', { touch: true, ios: true }], ['a desktop window', {}]]
const sizeOf = (app: App): Size => (app.touch ? { width: 390, height: 844 } : 'desktop')

async function open(size: Size, app: App, storage: Record<string, string> = {}) {
  const p = await f.page(size, storage, app)
  await f.go(p, `#/c/${thread.id}`)
  await p.locator('.composer textarea').first().waitFor()
  await p.locator('.status-line .job-line').nth(1).waitFor()
  return p
}

// The agent types (the line says it is working) for as long as the test needs it, then answers.
let typing: ReturnType<typeof setInterval> | undefined
const startWork = async () => {
  await thread.sendTyping()
  typing = setInterval(() => void thread.sendTyping().catch(() => {}), 5000)
}
const stopWork = async (p: Page) => {
  clearInterval(typing)
  await thread.send(`Done, step ${++seq}.`)
  await p.locator('.status-line .footer-line', { hasText: 'is working' }).waitFor({ state: 'detached', timeout: 25_000 })
}

/** Where the line's parts are drawn. */
const layout = (p: Page) =>
  p.evaluate(() => {
    const line = document.querySelector<HTMLElement>('.app .status-line > .footer-line')!
    const box = document.querySelector<HTMLElement>('.app .footer .composer-box') ?? document.querySelector<HTMLElement>('.app .footer')!
    const rect = (el: Element) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height } }
    const pad = parseFloat(getComputedStyle(line).paddingRight)
    const words = [...line.children].find((el) => el.classList.contains('num') && /is (working|typing)/.test(el.textContent ?? '')) as HTMLElement | undefined
    const count = line.querySelector('.strip-count')
    return {
      line: { ...rect(line), end: line.getBoundingClientRect().right - pad },
      lineHeight: Math.round(line.closest('.status-line')!.getBoundingClientRect().height),
      boxTop: Math.round(box.getBoundingClientRect().top),
      words: words && { ...rect(words), scroll: words.scrollWidth, client: words.clientWidth, text: words.textContent },
      count: count && rect(count),
      jobs: [...line.querySelectorAll<HTMLElement>('.job-line')].map((j) => ({ ...rect(j), text: j.innerText, mode: j.classList.contains('beside') ? 'beside' : 'words', name: j.getAttribute('aria-label'), title: j.getAttribute('title') ?? j.dataset['tip'], warn: Boolean(j.querySelector('svg')), ring: Boolean(j.querySelector('.job-ring')) })),
    }
  })

async function checkWorking(p: Page, strip: boolean) {
  const at = await layout(p)
  // The agent's words, whole and inside the line: on one line where the line has the room; where it
  // has not (a phone's strip, with "1 waiting" and two marks), they wrap and are never cut.
  const lines = Math.round(at.words!.height / 16)
  expect(at.words?.text).toMatch(new RegExp(`^${NAME} is working`))
  expect(at.words!.scroll).toBeLessThanOrEqual(at.words!.client)
  expect(at.words!.left).toBeGreaterThanOrEqual(at.line.left)
  expect(at.words!.right).toBeLessThanOrEqual(at.line.end + 0.5)
  expect(at.words!.height).toBeLessThanOrEqual(lines * 16 + 1)
  if (!strip) expect(lines).toBe(1)
  // Each job only its mark, after the words, at the line's end (before the count, which keeps its place).
  const models = at.jobs.find((j) => j.name?.startsWith('Model downloads'))!
  const build = at.jobs.find((j) => j.name?.startsWith('Release build'))!
  expect([models, build].map((j) => [j.mode, j.text.trim(), j.ring, j.warn])).toEqual([['beside', '49%', true, false], ['beside', '', false, true]])
  expect(models.name).toBe('Model downloads · 151 of 304.5 GB · 49%')
  expect(build.name).toMatch(/^Release build · running for \d+ (s|min) · no update since \d{2}:\d{2}$/)
  for (const j of at.jobs) expect(j.title).toBe(j.name)
  expect(at.jobs[0]!.left).toBeGreaterThanOrEqual(at.words!.right)
  expect(at.jobs[1]!.left).toBeGreaterThanOrEqual(at.jobs[0]!.right)
  const end = strip ? at.count!.left : at.line.end
  expect(at.jobs[1]!.right).toBeLessThanOrEqual(end + 0.5)
  expect(end - at.jobs[1]!.right).toBeLessThan(strip ? 12 : 2)
  if (strip) expect(at.count!.right).toBeCloseTo(at.line.end, 0)
  for (const j of at.jobs) expect(j.top).toBeGreaterThanOrEqual(at.line.top)
  return { ...at, lines }
}

async function checkIdle(p: Page, strip: boolean) {
  await expect.poll(async () => (await layout(p)).jobs.map((j) => j.mode)).toEqual(['words', 'words'])
  const at = await layout(p)
  expect(at.words).toBeUndefined()
  expect(at.jobs.map((j) => j.text).sort()).toEqual([expect.stringMatching(/^Model downloads · 151 of 304\.5 GB · 49%$/), expect.stringMatching(/^Release build · running for .+ · no update since \d{2}:\d{2}$/)])
  for (const j of at.jobs) expect(j.right).toBeLessThanOrEqual((strip ? at.count!.left : at.line.end) + 0.5)
  if (strip) expect(at.count!.right).toBeCloseTo(at.line.end, 0)
  return at
}

async function tapGoes(p: Page, touch: boolean) {
  const card = p.locator(`#m-${models} .job-card`)
  const job = p.locator('.status-line .job-line', { has: p.locator('.job-ring') })
  await (touch ? job.tap() : job.click())
  await expect.poll(() => card.evaluate((c) => { const r = c.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight })).toBe(true)
  // Back to the chat's end, where both cards are out of view.
  await p.locator('.messages').first().evaluate((m) => m.scrollTo({ top: m.scrollHeight }))
}

for (const [where, app] of MODES)
  test.skipIf(!behaviour)(`an agent at work keeps its words whole and the jobs go to the line's end as their marks; with none, the jobs have their words; nothing moves (${where})`, async () => {
    const p = await open(sizeOf(app), app)
    try {
      const idle = await checkIdle(p, false)
      await startWork()
      await p.locator('.status-line .footer-line', { hasText: 'is working' }).waitFor()
      const busy = await checkWorking(p, false)
      expect([busy.lineHeight, busy.boxTop]).toEqual([idle.lineHeight, idle.boxTop])
      await tapGoes(p, Boolean(app.touch))
      await checkWorking(p, false)
      await stopWork(p)
      const after = await checkIdle(p, false)
      expect([after.lineHeight, after.boxTop]).toEqual([idle.lineHeight, idle.boxTop])
    } finally {
      clearInterval(typing)
      await p.context().close()
    }
  }, 120_000)

test.skipIf(!behaviour)('with the send strip on the line: the agent words whole, the jobs\' marks before the count, the count at the right end; with no agent, the jobs\' words and the count', async () => {
  expect((await fromBot('/hub/hello', 'POST', { features: ['delivery'] }))[0]).toBe(200)
  await waitFor(() => f.hub.sessions.summaryOf(thread.id)?.sendChoice === true)
  const from = { kind: 'routine', name: 'Nightly tests' }
  expect((await fromBot(`/hub/queues/${thread.id}`, 'PUT', { seq: 1, items: [{ id: 'q-1', from, text: 'Run the slow tests', queuedAt: Date.now() }], left: [], sleep: null, merge_auto: true }))[0]).toBe(200)
  const lines: number[] = []
  for (const [, app] of MODES) {
    const p = await open(sizeOf(app), app)
    try {
      await p.locator('.send-strip .strip-count').waitFor()
      const idle = await checkIdle(p, true)
      await startWork()
      await p.locator('.send-strip', { hasText: 'is working' }).waitFor()
      const busy = await checkWorking(p, true)
      // A desktop has the room for one line. A wrapped line grows upward by its lines; the box never moves.
      if (!app.touch) expect(busy.lines).toBe(1)
      expect(busy.boxTop).toBe(idle.boxTop)
      if (busy.lines === 1) expect(busy.lineHeight).toBe(idle.lineHeight)
      else {
        expect(busy.lineHeight).toBeGreaterThan(idle.lineHeight)
        expect(busy.lineHeight - idle.lineHeight).toBeLessThanOrEqual((busy.lines - 1) * 16)
      }
      lines.push(busy.lines)
      await tapGoes(p, Boolean(app.touch))
      await stopWork(p)
      const after = await checkIdle(p, true)
      expect([after.lineHeight, after.boxTop]).toEqual([idle.lineHeight, idle.boxTop])
    } finally {
      clearInterval(typing)
      await p.context().close()
    }
  }
  // At 390 the name, "is working", two marks and "1 waiting" take two lines; a desktop, one.
  expect(lines).toEqual([2, 2, 1])
}, 240_000)

for (const theme of ['vocorum', 'dark'] as const)
  for (const [size, app] of [['phone', { touch: true }], ['desktop', {}]] as ReadonlyArray<readonly [string, App]>)
    test.skipIf(!stills)(`stills: an agent at work and two jobs, ${size}, ${theme} theme`, async () => {
      const p = await open(sizeOf(app), app, theme === 'dark' ? { theme: 'dark' } : {})
      try {
        await startWork()
        await p.locator('.status-line .footer-line', { hasText: 'is working' }).waitFor()
        await still(p, `jobline-working-${size}-${theme}`)
        await stopWork(p)
        await still(p, `jobline-idle-${size}-${theme}`)
      } finally {
        clearInterval(typing)
        await p.context().close()
      }
    }, 90_000)

test.skipIf(!stills)('stills: the same with the send strip on the line, phone, both themes', async () => {
  expect((await fromBot('/hub/hello', 'POST', { features: ['delivery'] }))[0]).toBe(200)
  await waitFor(() => f.hub.sessions.summaryOf(thread.id)?.sendChoice === true)
  expect((await fromBot(`/hub/queues/${thread.id}`, 'PUT', { seq: 1, items: [{ id: 'q-1', from: { kind: 'routine', name: 'Nightly tests' }, text: 'Run the slow tests', queuedAt: Date.now() }], left: [], sleep: null, merge_auto: true }))[0]).toBe(200)
  for (const theme of ['vocorum', 'dark'] as const) {
    const p = await open({ width: 390, height: 844 }, { touch: true }, theme === 'dark' ? { theme: 'dark' } : {})
    try {
      await p.locator('.send-strip .strip-count').waitFor()
      await startWork()
      await p.locator('.send-strip', { hasText: 'is working' }).waitFor()
      await still(p, `jobline-strip-working-phone-${theme}`)
      await stopWork(p)
      await still(p, `jobline-strip-idle-phone-${theme}`)
    } finally {
      clearInterval(typing)
      await p.context().close()
    }
  }
}, 120_000)
