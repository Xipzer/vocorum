// An agent's live run inside its steps, fed through the hub as a machine's bot sends it
// (PUT /hub/live/{thread}, docs/live-runs.md): while it works, the live thought row offers its
// reasoning as it streams and each running tool its progress, folded until asked for (and then
// open on this device until hidden); the text grows to a few lines and scrolls on its own, held
// at the newest line. A run at 20 sends a second draws only those rows: no message row, not the
// steps around them. A thread opened mid-run, or one that missed an event, asks for
// the whole state. When the run ends the rows settle to the step lines, and the finished thought
// keeps its reasoning to open again.
// T3_SHOTS=before|after takes the stills for the pair instead; "before" serves T3_WEB.

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { Message, ThreadChannel } from 'discord.js'
import { waitFor } from './helpers.ts'
import { chrome, SIZES, startScene, still, type Size } from './fixture-kit.ts'

const web = path.resolve(import.meta.dirname, '../web/dist')
const stage = process.env['T3_SHOTS'] ?? null
const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')
const ready = Boolean(chrome && fs.existsSync(path.join(stage === 'before' ? (process.env['T3_WEB'] ?? '') : web, 'index.html')))
const behaviour = ready && !stage
const stills = ready && Boolean(stage)

const SCENE = [
  'The map is ready. Now the docs site.',
  '-# ┣ shell _Build the docs site_',
  '-# thought · 15s · The build is slow because of the images',
  '-# ┣ read _docs/images.md_',
]
const THINKING = '-# thinking · 12s · Resize the images before the build'
const REASONING = [
  '**Sizing the images**',
  'The docs build spends most of its time in the image step: 41 PNGs, the largest 6 MB, all resized on every build.',
  'Resizing them once and keeping the results in the repo would take the build from about four minutes to under one.',
  'The gallery page uses the full-size files through a lightbox, so those need to stay; only the inline copies shrink.',
  'Plan: a script that writes 1600 px WebP copies beside each original, a check that fails when a copy is missing, and the pages pointing at the copies.',
  'Before that, check whether the theme already has an image pipeline that is just switched off.',
  'The theme config has `images.optimize: false` with a comment from March about a sharp install failing on the CI image.',
  'Sharp ships prebuilt binaries now; the CI image is Node 22, which they cover. Turning it back on may be the whole fix.',
  'If it is, the script is not needed: switch it on, run the build, compare the times, and check the gallery still gets full-size files.',
]
const PROGRESS = Array.from({ length: 14 }, (_, i) => `[${String(i + 1).padStart(2, '0')}/41] resize docs/images/${['map', 'survey', 'gate', 'bridge', 'river', 'plan', 'site'][i % 7]}-${i + 1}.png → 1600w.webp`).join('\n')

let s: Awaited<ReturnType<typeof startScene>>
let thread: ThreadChannel
let thinking: Message

beforeAll(async () => {
  if (!ready) return
  s = await startScene(stage === 'before' ? process.env['T3_WEB']! : web)
  thread = await s.demo.kimaki.threads.create({ name: 'Speed up the docs build' })
  // Twenty lines of conversation above, so the chat scrolls.
  for (let i = 0; i < 20; i++) await thread.send(`Earlier note ${i}: the docs site build was checked again and still takes about four minutes.`)
  for (const line of SCENE) await thread.send(line)
  thinking = await thread.send(THINKING)
  await waitFor(() => s.t.hub.sessions.summaryOf(thread.id)?.machine === 'workstation')
}, 120_000)
afterAll(async () => { await s?.stop() })

type Tool = { id: string; name: string; title: string; status: string; progress?: string }
const ALL = REASONING.join('\n\n')
const words = (n: number) => ALL.split(' ').slice(0, n).join(' ')
const shell = (progress?: string): Tool => ({ id: 't1', name: 'shell', title: 'Resize the doc images', status: 'running', ...(progress && { progress }) })
// The machine's bot: each send carries the reasoning from where the last one left off.
const bot = { run: 'run-1', seq: 0, held: '' }
async function put(body: Record<string, unknown>) {
  const r = await fetch(`${s.t.hub.localUrl}/hub/live/${thread.id}`, { method: 'PUT', headers: { authorization: `Bot ${s.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ seq: ++bot.seq, run: bot.run, ...body }) })
  expect(r.status).toBe(200)
}
async function reason(text: string, tools: Tool[] = []) {
  const offset = text.startsWith(bot.held) ? bot.held.length : 0
  await put({ reasoning: { block: 'b1', offset, text: text.slice(offset) }, tools })
  bot.held = text
}
async function startRun(run: string) {
  Object.assign(bot, { run, held: '' })
}
const endRun = async () => {
  await put({ reasoning: null, tools: [] })
  bot.held = ''
}
// `count` sends `every` ms apart, each a few words longer.
async function stream(from: number, count: number, every: number, tools: (i: number) => Tool[] = () => [], text = (i: number) => words(8 + i * 6)) {
  for (let i = from; i < from + count; i++) {
    await reason(text(i), tools(i))
    await new Promise((r) => setTimeout(r, every))
  }
}

async function open(size: Size, storage: Record<string, string> = {}, before?: (p: Page) => Promise<void>) {
  const p = await s.page(size, storage)
  await before?.(p)
  await s.go(p, `#/c/${thread.id}`)
  await p.locator('.messages .message', { hasText: 'Earlier note 19' }).waitFor()
  await thread.sendTyping()
  await p.locator('.steps-live .step-thought.live').waitFor()
  await p.mouse.move(2, 2)
  return p
}
const draws = (p: Page, part: string) => p.evaluate((part) => (window as unknown as { perfLog: () => { draws: Record<string, number> } }).perfLog().draws[part] ?? 0, part)
const box = (p: Page) => p.locator('.steps-live .step-reasoning.live')
const toggle = (p: Page) => p.locator('.steps-live .step-thought.live .step-toggle')

test.skipIf(!behaviour)('folded by default; Show reasoning streams it in a box held at its newest line; the choice stays on this device', async () => {
  await startRun('run-a')
  const p = await open(SIZES.laptop)
  await reason(words(12))
  await expect.poll(() => toggle(p).innerText()).toBe('Show reasoning')
  expect(await box(p).count()).toBe(0)
  await toggle(p).click()
  await expect.poll(() => toggle(p).innerText()).toBe('Hide')
  await stream(2, 60, 50)
  await thread.sendTyping()
  await expect.poll(() => box(p).innerText()).toContain('Turning it back on may be the whole fix')
  // Capped at nine lines, scrolled to the newest.
  const shape = await box(p).evaluate((el) => ({ height: el.clientHeight, gap: el.scrollHeight - el.scrollTop - el.clientHeight, over: el.scrollHeight > el.clientHeight }))
  expect(shape.height).toBeLessThanOrEqual(162)
  expect(shape.over).toBe(true)
  expect(shape.gap).toBeLessThan(4)
  // The text is the hub's, delta by delta, exactly.
  expect((await box(p).innerText()).replace(/\s+/g, ' ')).toBe(bot.held.replace(/\*\*|`/g, '').replace(/\s+/g, ' '))
  // Scrolled up in the box, it stays where the reader put it.
  await box(p).evaluate((el) => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')) })
  await reason(ALL)
  await p.waitForTimeout(200)
  expect(await box(p).evaluate((el) => el.scrollTop)).toBe(0)
  await p.context().close()

  // Another window on this device opens it straight away, mid-run: it asks the hub for the whole text.
  const again = await open(SIZES.laptop, { 'vocorum.steps.reasoning': '1' })
  await expect.poll(() => box(again).innerText()).toContain('the gallery still gets full-size files')
  await toggle(again).click()
  expect(await box(again).count()).toBe(0)
  expect(await again.evaluate(() => localStorage.getItem('vocorum.steps.reasoning'))).toBe('0')
  await again.context().close()
  await endRun()
}, 60_000)

test.skipIf(!behaviour)('a missed event: the next one starts past the text held, so the whole state is asked for', async () => {
  await startRun('run-b')
  let drop = false
  let dropped = 0
  const p = await open(SIZES.laptop, { 'vocorum.steps.reasoning': '1' }, (p) => p.routeWebSocket(/\/client\/events/, (ws) => {
    const server = ws.connectToServer()
    server.onMessage((m) => {
      if (drop && String(m).includes('"THREAD_LIVE"')) return void (dropped++, (drop = false))
      ws.send(m)
    })
    ws.onMessage((m) => server.send(m))
  }))
  await reason(words(20))
  await expect.poll(() => box(p).innerText()).toContain('The docs build spends')
  const asked: string[] = []
  p.on('request', (r) => { if (r.url().endsWith(`/client/threads/${thread.id}/live`)) asked.push(r.url()) })
  drop = true
  await reason(words(40))
  await expect.poll(() => dropped).toBe(1)
  await reason(words(60))
  await expect.poll(() => asked.length).toBe(1)
  await expect.poll(() => box(p).innerText()).toContain(words(60).split(' ').slice(-3).join(' '))
  expect((await box(p).innerText()).replace(/\s+/g, ' ')).toBe(words(60).replace(/\*\*|`/g, '').replace(/\s+/g, ' '))
  await p.context().close()
  await endRun()
}, 60_000)

test.skipIf(!behaviour)('a running tool shows its progress line, folded until asked; the step line it repeats gives way; the end clears it', async () => {
  await startRun('run-c')
  const p = await open(SIZES.laptop)
  await reason(words(12), [shell(PROGRESS)])
  const row = p.locator('.steps-live .live-tool')
  await expect.poll(() => row.locator('.step-line').innerText()).toMatch(/^┣ shell Resize the doc images\s*Show progress$/)
  expect(await row.locator('.step-progress').count()).toBe(0)
  await row.getByRole('button', { name: 'Show progress' }).click()
  const progress = row.locator('.step-progress')
  await expect.poll(() => progress.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(4)
  expect(await progress.evaluate((el) => el.clientHeight)).toBeLessThanOrEqual(90)
  await reason(words(12), [shell(`${PROGRESS}\n[15/41] resize docs/images/last.png → 1600w.webp`)])
  await expect.poll(() => progress.innerText()).toContain('[15/41]')
  // Kimaki posts the same tool as a step line: shown once, as the live row.
  const line = await thread.send('-# ┣ shell _Resize the doc images_')
  await thread.sendTyping()
  await expect.poll(() => p.locator('.steps-live').innerText()).toMatch(/^┣ shell Resize the doc images\s*Hide/)
  // The run ends: only the step lines are left.
  await endRun()
  await expect.poll(() => row.count()).toBe(0)
  await expect.poll(() => p.locator('.steps-live').innerText()).toMatch(/^┣ shell Resize the doc images$/)
  await p.context().close()
  await line.delete()
}, 60_000)

test.skipIf(!behaviour)('20 sends a second draw only the live rows: no message row, not the steps; the chat stays put', async () => {
  await startRun('run-d')
  const p = await open(SIZES.laptop, { 'vocorum.steps.reasoning': '1', 'vocorum.steps.progress': '1' })
  await p.evaluate(() => {
    const tasks = { count: 0 }
    Object.assign(window, { longTasks: tasks })
    new PerformanceObserver((list) => { tasks.count += list.getEntries().length }).observe({ type: 'longtask' })
  })
  await reason(words(8), [shell('[01/41] start')])
  await box(p).waitFor()
  // A typing notice draws the steps (who is working); the next is due after the window.
  await thread.sendTyping()
  await p.waitForTimeout(400)
  const chat = p.locator('.messages')
  const read = async () => ({ rows: await draws(p, 'message'), steps: await draws(p, 'steps'), thought: await draws(p, 'live-thought'), tools: await draws(p, 'live-tools') })
  const before = await read()
  // Five seconds of the run at 20 sends a second, reasoning and tool progress both growing.
  const progress = (i: number) => [shell(Array.from({ length: Math.ceil(i / 10) }, (_, j) => `[${j + 1}/41] resize image ${j + 1}`).join('\n') + '.'.repeat(i % 10))]
  const thought = (i: number) => ALL.slice(0, Math.ceil((ALL.length * i) / 120))
  await stream(1, 100, 50, progress, thought)
  await p.waitForTimeout(300)
  const after = await read()
  expect(after.rows - before.rows).toBe(0)
  expect(after.steps - before.steps).toBe(0)
  expect(after.thought - before.thought).toBeGreaterThan(80)
  expect(after.tools - before.tools).toBeGreaterThan(80)
  // At the newest, the chat stays at the newest as the box grows.
  expect(await chat.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(4)
  const cost = await p.evaluate(() => (window as unknown as { perfLog: () => { totals: Record<string, { n: number; ms: number; script: number; max: number; slow: number }> } }).perfLog().totals['THREAD_LIVE'])
  // Long tasks and event times depend on the machine (a starved test run has some): reported, not asserted.
  const longTasks = await p.evaluate(() => (window as unknown as { longTasks: { count: number } }).longTasks.count)
  if (process.env['T3_REPORT']) fs.appendFileSync(process.env['T3_REPORT'], `${JSON.stringify({ sends: 100, liveThought: after.thought - before.thought, liveTools: after.tools - before.tools, messageRows: after.rows - before.rows, steps: after.steps - before.steps, longTasks, event: cost })}\n`)
  // Scrolled back, the chat does not move while the run streams below.
  await chat.evaluate((el) => { el.scrollTop = 200 })
  await p.waitForTimeout(300)
  const at = await chat.evaluate((el) => el.scrollTop)
  await stream(101, 20, 50, progress, thought)
  expect(await chat.evaluate((el) => el.scrollTop)).toBe(at)
  await p.context().close()
  await endRun()
}, 90_000)

test.skipIf(!behaviour)('the thought ends and the run ends: the row folds in, its reasoning opens again from the steps', async () => {
  await startRun('run-e')
  const p = await open(SIZES.laptop, { 'vocorum.steps.reasoning': '1' })
  await reason(ALL)
  await box(p).waitFor()
  await thinking.edit('-# thought · 20s · Resize the images before the build')
  await endRun()
  await thread.sendTyping()
  await expect.poll(() => p.locator('.step-reasoning').count()).toBe(0)
  const done = p.locator('.step-thought:not(.live)', { hasText: 'Resize the images before the build' }).last()
  await done.getByRole('button', { name: 'Show reasoning' }).click()
  await expect.poll(() => p.locator('.step-reasoning').innerText()).toContain('the gallery still gets full-size files')
  expect(await p.locator('.step-reasoning.live').count()).toBe(0)
  await p.context().close()
  await thinking.edit(THINKING)
}, 60_000)

// Stills, one window per size: folded, reasoning open mid-stream, tool progress open, then the
// thought over and the run ended (its row, and its reasoning opened again).
test.skipIf(!stills)('stills', async () => {
  for (const size of [SIZES.uhd, SIZES.laptop, SIZES.phone] as Size[]) {
    await startRun(`still-${size.width}`)
    const p = await open(size)
    await reason(words(60), [shell(PROGRESS)])
    await still(p, shots, 'live-folded', size, stage!)
    await reason(words(230), [shell(PROGRESS)])
    if (stage === 'after') await toggle(p).click()
    await thread.sendTyping()
    await p.mouse.move(2, 2)
    await p.evaluate('document.activeElement?.blur()')
    await still(p, shots, 'live-reasoning', size, stage!)
    if (stage === 'after') await p.locator('.live-tool').getByRole('button', { name: 'Show progress' }).click()
    await p.mouse.move(2, 2)
    await p.evaluate('document.activeElement?.blur()')
    await still(p, shots, 'live-progress', size, stage!)
    if (stage === 'after') await p.evaluate(() => localStorage.setItem('vocorum.steps.progress', '0'))
    await thinking.edit('-# thought · 20s · Resize the images before the build')
    await endRun()
    const done = p.locator('.step-thought:not(.live)', { hasText: 'Resize the images before the build' })
    await done.waitFor()
    await still(p, shots, 'finished', size, stage!)
    if (stage === 'after') await done.getByRole('button', { name: 'Show reasoning' }).click()
    await p.mouse.move(2, 2)
    await p.evaluate('document.activeElement?.blur()')
    await still(p, shots, 'finished-open', size, stage!)
    await p.context().close()
    await thinking.edit(THINKING)
  }
}, 240_000)
