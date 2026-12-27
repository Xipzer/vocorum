// What asks the hub for something just as it restarts meets no hub. As long as the app says nothing of the restart, nor does
// it (hub-away.ts whenMissSaid): a file on its way stays as far as it was, and a log and its last line stay where they are.
import crypto from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

const SIZES = ['desktop', 'phone'] as const
const away = /hub is restarting|Waiting/

/** A chat with a file on its way: the hub has three parts of it, and the answer to the third is out until `cut` ends its line. */
async function halfWay(p: Page, name: string, words = '', gap: { door?: boolean } = {}) {
  const parts = f.hub.attachments.parts, take = parts.part, third = Promise.withResolvers<void>(), line = Promise.withResolvers<void>()
  let taken = 0
  parts.part = async (id, device, at, req) => {
    const took = await take.call(parts, id, device, at, req)
    if (++taken === 3) {
      third.resolve()
      await line.promise
      ;(req as IncomingMessage).socket.destroy()
    }
    return took
  }
  const thread = await f.demo.kimaki.threads.create({ name }), hub = await hubGap(f, p, false, gap)
  await f.go(p, `#/c/${thread.id}`)
  const box = p.locator('.composer textarea').first()
  await box.waitFor()
  await p.locator('.composer input[type=file]').first().setInputFiles({ name: 'tides.bin', mimeType: 'application/octet-stream', buffer: crypto.randomBytes(6_000_000) })
  if (words) {
    await box.fill(words)
    await box.press('Enter')
  }
  await third.promise
  return { hub, cut: () => line.resolve(), end: () => { line.resolve(); parts.part = take } }
}
/** How far it was said to be, each time that was another. */
const shares = (said: Array<string | null>) => said.flatMap((words) => (words === null ? [] : [Number(/^(?:Uploading )?(\d+)(?:%|$)/.exec(words)?.[1] ?? NaN)]))

for (const size of SIZES) test.skipIf(!ready)(`${size}: a message whose file is on its way says how far it is all through a restart, and never less`, async () => {
  const p = await f.page(size), file = await halfWay(p, `Tides ${size}`, 'High water')
  try {
    const line = p.locator('.message', { hasText: 'High water' }).locator('.upload-state')
    await expect.poll(async () => shares([await line.innerText()])[0]).toBeGreaterThan(5)
    const said = await file.hub.restart('.upload-state', file.cut), far = shares(said)
    expect(said.filter((words) => words && away.test(words))).toEqual([])
    expect(far[0]).toBeGreaterThan(5)
    expect(far).toEqual(far.toSorted((a, b) => a - b))
    await expect.poll(() => line.count(), { timeout: 15_000 }).toBe(0)
    await p.locator('.message:not(.sending)', { hasText: 'High water' }).locator('.file-link', { hasText: 'tides.bin' }).waitFor()
  } finally { file.end(); await p.context().close() }
}, 60_000)

for (const size of SIZES) test.skipIf(!ready)(`${size}: so does a file still in the box`, async () => {
  const p = await f.page(size), file = await halfWay(p, `Box ${size}`)
  try {
    const mark = p.locator('.upload-progress')
    await expect.poll(async () => Number(await mark.getAttribute('aria-valuenow'))).toBeGreaterThan(5)
    const said = await file.hub.restart('.upload-progress, .upload-waiting, .upload-thumb-mark', file.cut), far = shares(said)
    expect(said.filter((words) => words && away.test(words))).toEqual([])
    expect(far[0]).toBeGreaterThan(5)
    expect(far).toEqual(far.toSorted((a, b) => a - b))
    await expect.poll(() => p.locator('.upload-tile.busy, .upload-thumb.busy').count(), { timeout: 15_000 }).toBe(0)
  } finally { file.end(); await p.context().close() }
}, 60_000)

for (const [how, notice, pill, words] of [
  ['a restart that takes long', { update: true }, 'Updating the hub', 'The hub is restarting'],
  ['a hub that says nothing', undefined, 'Couldn’t connect to the hub', 'Waiting for connection'],
] as const) test.skipIf(!ready)(`${how}: the file says it with the app and not before, and goes on from where it was`, async () => {
  const p = await f.page('desktop'), file = await halfWay(p, `Long ${pill}`, 'Low water')
  try {
    const line = p.locator('.message', { hasText: 'Low water' }).locator('.upload-state')
    await expect.poll(async () => shares([await line.innerText()])[0]).toBeGreaterThan(5)
    const far = shares([await line.innerText()])[0]!
    const said = await file.hub.watch('.offline-notice .offline-words, .upload-state')
    file.cut()
    await file.hub.away(notice)
    await line.getByText(words).waitFor({ timeout: 20_000 })
    const until = await said()
    expect(until.filter((all) => all && away.test(all) && !all.includes(pill))).toEqual([])
    const after = await file.hub.watch('.upload-state')
    await file.hub.back()
    await expect.poll(() => line.count(), { timeout: 20_000 }).toBe(0)
    const on = shares((await after()).filter((all) => !all?.includes(words)))
    expect(on[0]).toBeGreaterThanOrEqual(far)
    expect(on).toEqual(on.toSorted((a, b) => a - b))
  } finally { file.end(); await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a restart that takes long, its ports held open: the file stays as far as it was, and goes on', async () => {
  const p = await f.page('desktop'), file = await halfWay(p, 'Long at an open door', 'Spring tide', { door: true })
  try {
    const line = p.locator('.message', { hasText: 'Spring tide' }).locator('.upload-state')
    await expect.poll(async () => shares([await line.innerText()])[0]).toBeGreaterThan(5)
    const said = await file.hub.watch('.upload-state')
    file.cut()
    await file.hub.away({ update: true })
    await p.locator('.offline-notice .offline-words').getByText('Updating the hub').waitFor({ timeout: 20_000 })
    await file.hub.back()
    await expect.poll(() => line.count(), { timeout: 20_000 }).toBe(0)
    const all = await said(), far = shares(all)
    expect(all.filter((words) => words && away.test(words))).toEqual([])
    expect(far).toEqual(far.toSorted((a, b) => a - b))
  } finally { file.end(); await p.context().close() }
}, 60_000)

const letters = (i: number) => String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26))
/** The log of one machine, open at its last line, as it moves for everybody. `reads`: when the hub was asked for it. */
async function log(size: (typeof SIZES)[number]) {
  const p = await f.page(size, {}, { motion: true }), hub = await hubGap(f, p), reads: number[] = [], tap = size === 'phone'
  let lines = 90
  await rewriteState(p, (s) => ({ ...s, features: [...new Set([...(s.features ?? []), 'machine-log'])], machines: ['studio', 'attic'] }))
  await p.route('**/client/overview', (r) => r.fulfill({ json: { machines: [{ name: 'studio', online: true, running: 0, waiting: 0, failed: 0 }, { name: 'attic', online: false, running: 0, waiting: 0, failed: 0 }], sessions: [] } }))
  await p.route('**/client/machines/studio/log', (r) => { reads.push(performance.now()); return r.fulfill({ json: { lines: Array.from({ length: lines }, (_, i) => ({ level: 'info', text: `Buoy ${letters(i)} answered`, at: 1_700_000_000_000 + i })) } }) })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (tap) await p.locator('.chat-header .menu').first().tap()
  for (const button of [p.locator('.machines-button').first(), p.locator('.machines-panel').getByRole('tab', { name: 'Logs', exact: true })]) await (tap ? button.tap() : button.click())
  await p.locator('.log-row').last().waitFor()
  await p.waitForFunction(() => document.getAnimations().every((x) => x.playState !== 'running'))
  // How far from its end it stands, and where its first pixel is, as each frame was drawn.
  const places = await p.evaluateHandle(() => {
    const seen = { on: true, end: 0, tops: new Set<number>() }, look = () => {
      const body = document.querySelector('.db-log-body')
      if (!body || !seen.on) return
      seen.end = Math.max(seen.end, Math.abs(body.scrollHeight - body.clientHeight - body.scrollTop))
      seen.tops.add(Math.round(body.getBoundingClientRect().top))
      requestAnimationFrame(() => setTimeout(look))
    }
    look()
    return seen
  })
  return {
    p, hub, reads, writes: (more: number) => void (lines += more), said: p.locator('.log-said'), asks: () => p.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')) }),
    stood: () => places.evaluate((seen) => { seen.on = false; return { end: seen.end, tops: seen.tops.size } }),
  }
}

for (const size of SIZES) test.skipIf(!ready)(`${size}: a log asked for as the hub restarts stands still at its last line, and is asked for again as the hub is back`, async () => {
  const l = await log(size)
  try {
    const before = l.reads.length
    expect(await l.hub.restart('.log-quiet', l.asks)).toEqual([null])
    expect(l.reads.length).toBeGreaterThan(before)
    const stood = await l.stood()
    expect(stood.tops, 'its lines went down and up').toBe(1)
    expect(stood.end).toBeLessThanOrEqual(1)
  } finally { await l.p.context().close() }
}, 60_000)

for (const size of SIZES) test.skipIf(!ready)(`${size}: once the app says that the hub is away the log does too, still at its last line, until the hub is back`, async () => {
  const l = await log(size)
  try {
    await l.hub.away()
    await l.asks()
    await l.said.getByText('No answer. Trying again.').waitFor()
    expect(await l.p.locator('.offline-notice').count()).toBe(1)
    // What was written meanwhile comes with the answer that takes the line away.
    l.writes(12)
    await l.hub.back()
    await l.said.getByText('No answer. Trying again.').waitFor({ state: 'detached', timeout: 3000 })
    await l.p.waitForTimeout(400)
    await l.p.locator('.log-row').last().getByText(`Buoy ${letters(101)} answered`).waitFor()
    expect(await l.p.getByRole('button', { name: 'To the newest line' }).count()).toBe(0)
    expect((await l.stood()).end).toBeLessThanOrEqual(1)
  } finally { await l.p.context().close() }
}, 60_000)
