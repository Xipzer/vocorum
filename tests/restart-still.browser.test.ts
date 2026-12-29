// Nothing moves as the hub restarts, which every update brings, and nothing is said to have failed: he presses nothing
// meanwhile, so all he looks at stays where it is. Every surface (tests/scenes-kit.ts), a few at a time and each in a window of
// its own, over a hub that stops in order and another one that starts on its data and port, and answers late.
// SCENES=, SIZES= are regexes; LEAPS_OUT=<dir> writes what was found.
import fs from 'node:fs'
import path from 'node:path'
import type { CDPSession, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { engine, holdDate, ready, type Fold } from './fold-kit.ts'
import { inTurn, waitFor } from './helpers.ts'
import { hubGap } from './hub-gap.ts'
import { answers, leaps, watchLeaps, type Leap } from './leaps-kit.ts'
import { foldsWithScenes, HELD_BACK, MIN, NOW, SCENES, SIZES, type Scene, type Seed, type Size } from './scenes-kit.ts'

const only = (name: string) => new RegExp(process.env[name] || '.')
// As it was measured on his: 3.4 s without the hub, and the computer 2.5 s after it.
const LATE = 300, AWAY = 3400, BOT = 2500, out = process.env['LEAPS_OUT']
// A window of WebKit's takes some 350 MB, and a run on the other computer may have 2.5 GB.
const AT_ONCE = engine === 'webkit' ? 3 : 5
// These have no line to the hub that could go: it is gone already, or nobody is signed in.
const NO_LINE = /^(offline|unreachable|sign-in)$/

let fold: { f: Fold; s: Seed } | undefined
beforeAll(async () => {
  if (!ready) return
  if (out) fs.mkdirSync(out, { recursive: true })
  fold = (await foldsWithScenes(1))[0]
  await atWork()
}, 300_000)
afterAll(async () => {
  clearInterval(says)
  if (fold) await answers('Ending the hub', 30_000, fold.f.stop()).catch(() => {})
  vi.useRealTimers()
})

let says: ReturnType<typeof setInterval> | undefined
/** Its computer says what it is at, and again as long as it is there: a run the hub knows of outlasts its restart, one that only the
 *  page was told of does not. */
async function atWork() {
  const { f, s } = fold!, put = (where: string, method: string, body: unknown) => fetch(`${f.origin}${where}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${where}: ${r.status}`)))) as Promise<{ activityEpoch: string }>
  const { activityEpoch: epoch } = await put('/hub/hello', 'POST', { features: ['activity-v1'] })
  let seq = 0
  const say = () => put('/hub/activity', 'PUT', { epoch, seq: ++seq, threads: [{ id: s.working.id, running: true, workers: false, waiting: false, startedAt: NOW - 12 * MIN }] })
  await say()
  says = setInterval(() => void say().catch(() => {}), 5000)
}

type Open = { scene: Scene; p: Page; gap: Awaited<ReturnType<typeof hubGap>> }
async function opened(scene: Scene, size: Size): Promise<Open> {
  const { f, s } = fold!
  const p = await f.page({ width: size.width, height: size.height }, scene.storage ?? {}, { touch: size.touch, windows: Boolean(scene.windows), motion: true })
  try {
    p.setDefaultTimeout(20_000)
    const cdp = engine === 'chromium' ? await p.context().newCDPSession(p) : { send: async () => ({}) } as unknown as CDPSession
    await holdDate(p, NOW)
    await p.route('**/client/**', async (r) => { await new Promise((done) => setTimeout(done, LATE)); await r.fallback().catch(() => {}) })
    for (const held of HELD_BACK) await p.route(held, (r) => (r.request().method() === 'GET' ? r.fallback() : r.fulfill({ status: 204 })))
    await p.route(() => true, (r) => (r.request().method() === 'DELETE' ? r.fulfill({ status: 204 }) : r.fallback()))
    // As the Windows app its shell holds the line.
    const gap = await hubGap(f, p, scene.windows, { says: scene.says })
    await scene.run({ p, cdp, f, s, size, phone: size.kind === 'phone', touch: size.touch })
    await waitFor(gap.known, { timeout: 20_000 })
    return { scene, p, gap }
  } catch (e) {
    await p.context().close()
    throw e
  }
}

/** From now on: what is said to have failed that was not said before. A restart is over by itself, so there is nothing to say. */
const saysFailed = () => {
  const FAILED = /(Couldn.t|Could not|Can.t|No answer|did not|not reach|failed|unavailable)[^.]{0,60}/gi
  const w = window as unknown as { failed: string[] }, had = new Set(document.body.textContent!.match(FAILED))
  w.failed = []
  new MutationObserver((all) => {
    for (const m of all) for (const el of m.type === 'characterData' ? [m.target] : m.addedNodes) for (const words of el.textContent?.match(FAILED) ?? []) {
      if (!had.has(words)) (had.add(words), w.failed.push(words))
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true })
}

const CASES = SIZES.filter((s) => (process.env['SIZES'] ? only('SIZES').test(s.id) : s.id === 'desktop' || s.id === 'phone-390')).flatMap((size) => {
  const mine = SCENES.filter((x) => only('SCENES').test(x.name) && !NO_LINE.test(x.name) && (!x.on || x.on(size)))
  return Array.from({ length: Math.ceil(mine.length / AT_ONCE) }, (_, i) => ({ size, some: mine.slice(i * AT_ONCE, (i + 1) * AT_ONCE) }))
})
for (const { size, some } of inTurn(CASES, 2))
  test.skipIf(!ready)(`${size.id}: nothing moves as the hub restarts, ${some.map((x) => x.name).join(', ')}`, async () => {
    const { f } = fold!, on: Open[] = [], shut: string[] = []
    // On a busy computer one of them may not open in time: once more, by itself.
    await Promise.all(some.map(async (scene) => {
      try { on.push(await opened(scene, size).catch(() => opened(scene, size))) } catch (e) { shut.push(`${scene.name}: ${String(e).split('\n')[0]}`) }
    }))
    try {
      await new Promise((done) => setTimeout(done, 1500))
      for (const { p } of on) await Promise.all([p.evaluate(saysFailed), watchLeaps(p, 'body', true)])
      await new Promise((done) => setTimeout(done, 300))
      await Promise.all(on.map(({ gap }) => gap.away({ update: true })))
      const gone = performance.now()
      clearInterval(says)
      const comes = await f.restart()
      // Another hub asks anew for what the tests' first one was told not to ask for.
      f.hub.updates.stop()
      await new Promise((done) => setTimeout(done, AWAY - (performance.now() - gone)))
      await Promise.all(on.map(({ gap }) => gap.back()))
      await new Promise((done) => setTimeout(done, BOT))
      await comes()
      await atWork()
      for (const { gap } of on) await waitFor(gap.known, { timeout: 20_000 })
      await new Promise((done) => setTimeout(done, 1500))
      const moved: Array<Leap & { scene: string }> = [], failed: string[] = []
      for (const { scene, p } of on) {
        const seen = await leaps(p, 21)
        moved.push(...seen.found.map((l) => ({ scene: scene.name, ...l })))
        failed.push(...(await p.evaluate(() => (window as unknown as { failed: string[] }).failed)).map((words) => `${scene.name}: ${words}`))
        expect(seen.frames, `${scene.name}: too few pictures to see a move in`).toBeGreaterThan(20)
        if (out) await p.screenshot({ path: path.join(out, `${size.id}-${scene.name}.png`) })
      }
      if (out) fs.appendFileSync(path.join(out, 'all.jsonl'), JSON.stringify({ size: size.id, some: some.map((x) => x.name), shut, moved, failed }) + '\n')
      const told = [...shut, ...moved.map((x) => `${x.scene}: ${x.x} px across, ${x.y} px down after ${x.at} ms, ${x.count} in all: ${x.what}`), ...failed].join('\n')
      expect({ shut, moved, failed }, told).toEqual({ shut: [], moved: [], failed: [] })
    } finally {
      await Promise.all(on.map(({ p }) => p.context().close()))
    }
  }, 240_000)
