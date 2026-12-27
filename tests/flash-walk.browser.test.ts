// Whatever is pushed or laid over the app and goes again (a page of Settings, a sheet, a panel, a dialog, the picture viewer)
// is drawn on no frame after the move that took it off, and stands in its place on no frame before the move that brings it: on
// the phone, the iPad and the computer, by every way out it has, with an app that answers late (flash-kit.ts): once from rest,
// and once again while it is still on its way in, from where it is. And on a phone it is opaque from the first frame it is drawn
// in: what comes over the app slides in whole, only the dark behind it fades. What a design has come up by a fade says so
// (`fades`).
// All of it takes many minutes: a run by itself takes the few that stand for the rest, a round before a release six of those in
// turn, FLASH=all every one, FLASH=<words> those whose name has them.
import fs from 'node:fs'
import type { Locator } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { answersLate, flashedSoFar, flashes, slower, thinSoFar, watchFlashes, type Flash, type Thin } from './flash-kit.ts'
import { behaviour, engine } from './fold-kit.ts'
import { inTurn } from './helpers.ts'
import { boxOf, f, hold, leaves, midway, OVERS, s, startOvers, WAYS, type At, type Box, type Over, type Way } from './overs-kit.ts'
import { SCREENS, type Screen } from './surfaces-kit.ts'
import { settle } from './touch-kit.ts'

const LATE = Number(process.env['LATE'] ?? 100), ASKED = process.env['FLASH']
beforeAll(async () => { if (behaviour) await startOvers() }, 180_000)
afterAll(async () => { if (behaviour) await f.stop() })

type Row = { screen: Screen; name: string; way: string; closed: boolean | null; flashes: Flash[]; thin?: Thin[] }
const table: Row[] = [], unwalked: string[] = []
async function walk(one: Over, screen: Screen, tell: (row: Row) => void) {
  const touch = screen !== 'computer', p = await f.page(SCREENS[screen], { theme: 'dark' }, { touch, ios: touch, motion: true })
  await answersLate(p, LATE)
  const press = async (l: Locator) => { await l.first().waitFor(); await settle(p); await (touch ? l.first().tap() : l.first().click()); if (!touch) await p.mouse.move(SCREENS[screen].width / 2, 2) }
  const at: At = { p, f, s, screen, touch, press, look: async () => {} }
  let trying = 'it opened'
  const gone = (ms: number) => p.locator(one.is).first().waitFor({ state: 'detached', timeout: ms }).then(() => true, () => false)
  const rest = async () => { await settle(p); await p.waitForTimeout(LATE * 2 + 150); await settle(p) }
  try {
    await one.hub?.(at)
    let watched = false, steps = 0
    const begin = async (slow: boolean) => {
      if (watched) await flashes(p)
      watched = false
      await p.goto('about:blank')
      await one.from(at)
      // In view by now, or the press would scroll there, and what is about it would come and go.
      await one.by(at).scrollIntoViewIfNeeded().catch(() => {})
      if (slow) await slower(p)
      await rest()
      steps = await p.evaluate(() => history.length)
      await watchFlashes(p)
      watched = true
    }
    const boxes = new Map<Way, Box | undefined>()
    for (const slow of [false, true]) {
      if (slow && process.env['AT_ONCE'] === '0') break
      await begin(slow)
      for (const how of one.ways ?? WAYS) {
        if (((how.startsWith('swiped') || how === 'pulled') && !touch) || (how === 'swiped' && !one.page) || (slow && !boxes.has(how))) continue
        if (!(await one.by(at).isVisible().catch(() => false)) || (await p.locator(one.is).count())) await begin(slow)
        await flashedSoFar(p)
        trying = slow ? `${how}, at once` : how
        const by = one.by(at)
        if (one.held) await hold(at, by); else if (touch) await by.tap(); else await by.click()
        await p.locator(one.is).first().waitFor()
        if (!slow) await rest()
        else if (!(await midway(p, one.is))) return void (await flashes(p))
        const thin = slow ? [] : await thinSoFar(p, one.is), opened = await flashedSoFar(p)
        if (opened.length || thin.length) tell({ screen, name: one.name, way: 'opened', closed: null, flashes: opened, thin })
        const box = slow ? boxes.get(how) : await boxOf(p, one)
        // (Of a computer's panel Back is no way out: it would leave the app.)
        if ((how === 'Back' && (await p.evaluate(() => history.length)) === steps) || !(await leaves(at, one, how, box))) continue
        const closed = await gone(slow ? 4000 : 2500)
        await rest()
        tell({ screen, name: one.name, way: slow ? `${how}, at once` : how, closed, flashes: await flashedSoFar(p) })
        if (closed) boxes.set(how, box)
        else await begin(slow)
      }
    }
    await flashes(p)
  } catch (error) { throw new Error(`${trying} (${p.url().replace(/^https?:\/\/[^/]*/, '')}): ${String(error).split('\n').slice(0, 3).join(' ')}`) } finally { await p.context().close() }
}

test.skipIf(!behaviour)('the eye: what a move brought while the page was too busy to draw it has not flashed, what was gone for a moment has', async () => {
  const p = await f.page(SCREENS.phone, { theme: 'dark' }, { touch: true, ios: true, motion: true }), told: Record<string, string[]> = {}
  try {
    await p.goto('about:blank')
    await p.setContent('<style>@keyframes back { from { transform: translateX(-60%) } } i { position: fixed; width: 300px; height: 300px } .gone { visibility: hidden } .back { animation: back 90ms }</style><i>A page</i>')
    await watchFlashes(p)
    for (const how of ['by the stylesheet, on no frame', 'by a script, on no frame', 'on one frame, looked at late', 'by nothing']) {
      await p.evaluate(async (how) => {
        const it = document.querySelector('i')!, frames = async (n: number) => { while (n--) await new Promise(requestAnimationFrame) }
        it.className = ''
        await frames(20)
        it.className = 'gone'
        await frames(3)
        // Between two frames, as a press is.
        await new Promise((done) => setTimeout(done))
        it.className = /stylesheet|late/.test(how) ? 'back' : ''
        if (/script/.test(how)) it.animate([{ transform: 'translateX(-60%)' }, {}], 90)
        // (An engine gives it its start in a task of its own, before the next frame or after it.)
        for (const run of it.getAnimations()) run.startTime = document.timeline.currentTime
        if (/late/.test(how)) await frames(1)
        for (const until = performance.now() + 150; performance.now() < until;);
        await frames(4)
      }, how)
      told[how] = (await flashedSoFar(p)).map((x) => x.how)
    }
  } finally { await p.context().close() }
  expect(told).toEqual({ 'by the stylesheet, on no frame': [], 'by a script, on no frame': [], 'on one frame, looked at late': [], 'by nothing': ['out'] })
})

test.skipIf(!behaviour)('the eye: what has just come and leaves with the thing it hangs on has not flashed, what has just come and then sets out to come has', async () => {
  const p = await f.page(SCREENS.phone, { theme: 'dark' }, { touch: true, ios: true, motion: true }), told: Record<string, string[]> = {}
  try {
    await p.goto('about:blank')
    // As the message box does, with a drawer under it: up over it, and down to the foot of the screen, which has no room for the drawer.
    await p.setContent('<style>b { position: fixed; top: 100% } b.up { transform: translateY(-300px) } i { position: absolute; width: 300px; height: 300px }</style><b><i hidden>What it holds</i></b>')
    await watchFlashes(p)
    for (const how of ['goes', 'comes']) {
      await p.evaluate(async (how) => {
        const foot = document.querySelector('b')!, it = document.querySelector('i')!, frames = async (n: number) => { while (n--) await new Promise(requestAnimationFrame) }, up = { transform: 'translateY(-300px)' }, down = { transform: 'none' }
        foot.className = 'up'
        await frames(20)
        it.hidden = false
        await frames(4)
        // Between two frames, as a press is. The next one comes late: half of the move is over in it.
        await new Promise((done) => setTimeout(done))
        if (how === 'goes') foot.className = ''
        const run = foot.animate(how === 'goes' ? [up, down] : [down, {}], 4000)
        run.startTime = Number(document.timeline.currentTime) - 2000
        await frames(3)
        run.finish()
        await frames(4)
        it.hidden = true
      }, how)
      told[how] = (await flashedSoFar(p)).map((x) => x.how)
    }
  } finally { await p.context().close() }
  expect(told).toEqual({ goes: [], comes: ['early'] })
})

const chosen = OVERS.filter((one) => (ASKED === 'all' ? true : ASKED ? new RegExp(ASKED).test(one.name) : one.few))
const all = (['phone', 'iPad', 'computer'] as const).flatMap((screen) => chosen.filter((one) => !one.on || one.on.includes(screen)).map((one) => ({ screen, one })))
const due = ASKED ? all : inTurn(all, 6)
for (const screen of new Set(due.map((c) => c.screen))) test.skipIf(!behaviour)(`${screen}: what has gone stands there on no frame more, and what comes on none before its move`, async () => {
  const left = due.filter((c) => c.screen === screen).map((c) => c.one), missed: string[] = [], rows: Row[] = []
  const next = async () => {
    for (let one = left.shift(); one; one = left.shift()) {
      const mine: Row[] = [], name = one.name
      // On a busy computer a press can come to nothing: it is walked once more.
      const why = await walk(one, screen, (row) => mine.push(row)).catch(() => (mine.length = 0, walk(one!, screen, (row) => mine.push(row)))).then(() => null, (error: unknown) => String(error))
      if (why) missed.push(`${name}: ${why}`)
      else if (!mine.some((r) => r.closed)) missed.push(`${name}: nothing closed it`)
      rows.push(...mine)
      unwalked.push(...missed.splice(0).map((m) => `${screen} | ${m}`))
    }
  }
  await Promise.all(Array.from({ length: Number(process.env['PAGES'] ?? (engine === 'webkit' ? 2 : 3)) }, next))
  table.push(...rows)
  if (process.env['FLASHES_OUT']) fs.writeFileSync(process.env['FLASHES_OUT'], JSON.stringify({ rows: table, missed: unwalked }, null, 1))
  expect(rows.flatMap((r) => r.flashes.map((x) => `${r.name}, ${r.way}: ${x.how} ${x.what}`)), 'it flashed').toEqual([])
  const meant = new Set(OVERS.filter((one) => one.fades).map((one) => one.name))
  expect([...new Set(rows.filter((r) => screen === 'phone' && !meant.has(r.name)).flatMap((r) => (r.thin ?? []).filter((x) => x.itself).map((x) => `${r.name}: ${x.what}`)))], 'he saw through it as it came').toEqual([])
  expect(unwalked.filter((m) => m.startsWith(screen)), 'could not be walked').toEqual([])
}, 1_800_000)
