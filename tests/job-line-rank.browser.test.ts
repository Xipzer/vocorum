// Jobs share the waiting count and panel, even without a queue.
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

type App = { touch?: boolean; ios?: boolean; tablet?: boolean }
const MODES: ReadonlyArray<readonly [string, App]> = [['a phone browser', { touch: true }], ['the phone app', { touch: true, ios: true }], ['the tablet app', { touch: true, ios: true, tablet: true }], ['a desktop window', {}]]
const sizeOf = (app: App): Size => (app.tablet ? { width: 1024, height: 768 } : app.touch ? { width: 390, height: 844 } : 'desktop')

async function open(size: Size, app: App, storage: Record<string, string> = {}) {
  const p = await f.page(size, storage, app)
  await f.go(p, `#/c/${thread.id}`)
  await p.locator('.composer textarea').first().waitFor()
  await p.locator('.status-line .strip-count', { hasText: '2 running' }).waitFor()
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
    // The message box as it is seen: a phone's own, a wide window's whole footer.
    const footer = document.querySelector<HTMLElement>('.app .footer')!, own = footer.querySelector<HTMLElement>('.composer-box')
    const seen = own?.offsetWidth ? own : footer
    const innerEdge = rect(seen).right - parseFloat(getComputedStyle(seen).borderRightWidth)
    const words = [...line.querySelectorAll('.line-part .num')].find((el) => /is (working|typing)/.test(el.textContent ?? '')) as HTMLElement | undefined
    const count = line.querySelector('.strip-count')
    const figures = document.createRange()
    if (count) figures.selectNodeContents(count)
    return {
      // One rule for every device: the count ends at the box's edge (an iPad had it 16pt further in than a phone).
      line: { ...rect(line), end: innerEdge },
      lineHeight: Math.round(line.closest('.status-line')!.getBoundingClientRect().height),
      boxTop: Math.round(box.getBoundingClientRect().top),
      words: words && { ...rect(words), scroll: words.scrollWidth, client: words.clientWidth, text: words.textContent },
      count: count && rect(count),
      figuresEnd: rect(seen).right - figures.getBoundingClientRect().right,
      label: count?.textContent,
    }
  })

async function checkCount(p: Page, queued: boolean) {
  const label = queued ? '2 running · 1 waiting' : '2 running'
  await expect.poll(async () => (await layout(p)).label).toBe(label)
  const at = await layout(p)
  expect(at.count!.right).toBeCloseTo(at.line.end, 0)
  // Where the figures of the list it opens end.
  expect(at.figuresEnd).toBeCloseTo(17, 0)
  expect(await p.locator('.status-line .job-ring').count()).toBe(0)
  return at
}

async function checkWorking(p: Page, strip: boolean) {
  const at = await checkCount(p, strip)
  const lines = Math.round(at.words!.height / 16)
  expect(at.words?.text).toMatch(new RegExp(`^${NAME} is working`))
  expect(at.words!.scroll).toBeLessThanOrEqual(at.words!.client)
  expect(at.words!.left).toBeGreaterThanOrEqual(at.line.left)
  expect(at.words!.right).toBeLessThanOrEqual(at.count!.left)
  return { ...at, lines }
}

async function checkIdle(p: Page, strip: boolean) {
  const at = await checkCount(p, strip)
  expect(at.words).toBeUndefined()
  return at
}

async function tapGoes(p: Page, touch: boolean) {
  const card = p.locator(`#m-${models} .job-card`)
  const count = p.locator('.status-line .strip-count')
  const queued = (await count.innerText()).includes('waiting')
  await (touch ? count.tap() : count.click())
  const jobs = p.getByRole('region', { name: 'Running' })
  await jobs.waitFor()
  expect(await jobs.locator('.job-line').count()).toBe(2)
  expect(await jobs.innerText()).toContain('Stalled')
  expect(await jobs.innerText()).not.toContain('0%')
  expect(await p.locator('.wait-panel .queue-list').count()).toBe(queued ? 1 : 0)
  if (queued) await p.locator('.queue-list').getByText('Run the slow tests').waitFor()
  const job = jobs.getByRole('button', { name: /Model downloads/ })
  expect(await job.innerText()).toContain('151 done · 153.5 left')
  // The row opens in place, with its card loaded too; only Jump moves the chat.
  await (touch ? job.tap() : job.click())
  expect(await job.getAttribute('aria-expanded')).toBe('true')
  const jump = job.locator('xpath=ancestor::div[contains(concat(" ", @class, " "), " job-target ")][1]').getByRole('button', { name: 'Jump to job in chat' })
  await (touch ? jump.tap() : (await job.hover(), jump.click()))
  await jobs.waitFor({ state: 'detached' })
  await expect.poll(() => card.evaluate((c) => { const r = c.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight })).toBe(true)
  // Back to the chat's end, where both cards are out of view.
  await p.locator('.messages').first().evaluate((m) => m.scrollTo({ top: m.scrollHeight }))
}

for (const [where, app] of MODES)
  test.skipIf(!behaviour)(`jobs alone use one control and jump to the right message (${where})`, async () => {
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

test.skipIf(!behaviour)('jobs and queued messages share a count and open in separate sections', async () => {
  expect((await fromBot('/hub/hello', 'POST', { features: ['delivery'] }))[0]).toBe(200)
  await waitFor(() => f.hub.sessions.summaryOf(thread.id)?.sendChoice === true)
  const from = { kind: 'routine', name: 'Nightly tests' }
  expect((await fromBot(`/hub/queues/${thread.id}`, 'PUT', { seq: 1, items: [{ id: 'q-1', from, text: 'Run the slow tests', queuedAt: Date.now() }], left: [], sleep: null, merge_auto: true }))[0]).toBe(200)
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
      await tapGoes(p, Boolean(app.touch))
      await stopWork(p)
      const after = await checkIdle(p, true)
      expect([after.lineHeight, after.boxTop]).toEqual([idle.lineHeight, idle.boxTop])
    } finally {
      clearInterval(typing)
      await p.context().close()
    }
  }
}, 240_000)

for (const theme of ['vocorum', 'dark'] as const)
  for (const [size, app] of [['phone', { touch: true, ios: true }], ['tablet', { touch: true, ios: true, tablet: true }], ['desktop', {}]] as ReadonlyArray<readonly [string, App]>)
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
    const p = await open({ width: 390, height: 844 }, { touch: true, ios: true }, theme === 'dark' ? { theme: 'dark' } : {})
    try {
      await p.locator('.send-strip .strip-count').waitFor()
      await startWork()
      await p.locator('.send-strip', { hasText: 'is working' }).waitFor()
      await still(p, `jobline-strip-working-phone-${theme}`)
      await p.locator('.strip-count').tap()
      await p.locator('.waiting-jobs').waitFor()
      await still(p, `jobline-open-phone-${theme}`)
      await p.locator('.strip-count').tap()
      await stopWork(p)
      await still(p, `jobline-strip-idle-phone-${theme}`)
    } finally {
      clearInterval(typing)
      await p.context().close()
    }
  }
}, 120_000)
