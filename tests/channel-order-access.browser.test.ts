// A second order gesture waits behind a held first move (reviewer Part 22c on 731e59685). An access
// check arrives meanwhile. If it returns exactly the access the gesture had, the gesture is still
// sent. If anything about that access changed, the gesture is retired and the person is told,
// whether it was a sidebar drag (no control shows it: a notice) or a Settings button (its page).
// A move shows at once, so Berry, last by a move still on its way, has no "Move down" to queue.
import { expect, test, beforeAll, afterAll } from 'vitest'
import { snowflake } from '../src/config.ts'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

const ACCESS = 'Channel access changed. Check this edit again.'
type Input = 'drag' | 'button'
type Change = 'none' | 'snapshot' | 'same access' | 'changed access'
const cases: Array<[Input, Change]> = []
for (const input of ['drag', 'button'] as const) for (const change of ['none', 'snapshot', 'same access', 'changed access'] as const) cases.push([input, change])

const setup = async (second: 'repeat' | 'last' | 'drag') => {
  const page = await f.page('desktop', { theme: 'dark' })
  page.setDefaultTimeout(4000)
  const guild = f.demo.website.guildId
  const make = (name: string, position: number, parent_id: string | null = null) => ({
    id: snowflake(), name, position, guild_id: guild, parent_id, permissions: '8', permission_overwrites: [] as never[],
    type: parent_id ? 0 as const : 4 as const,
  })
  const one = make('Acorn', 1), two = make('Beech', 2)
  const kids = ['Apricot', 'Berry', 'Cherry'].map((name, i) => make(name, i, one.id))
  const [a, b, c] = kids as [typeof one, typeof one, typeof one]
  const rows = [one, two, ...kids]
  const row = (id: string) => rows.find(r => r.id === id)!
  const gate = Promise.withResolvers<void>()
  type Move = { id: string; position: number; parent_id?: string | null }
  const writes: Move[][] = []
  const frame = () => page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
  const locate = (r: typeof a) => page.locator(`.sidebar [data-nav="${r.id}"]`)
  const layer = page.locator('.settings-layer')
  const button = (name: string) => layer.getByRole('button', { name, exact: true })
  const drop = async (source: typeof a, target: typeof a) => {
    const start = locate(source), end = locate(target)
    if (engine === 'webkit') {
      const dataTransfer = await page.evaluateHandle(() => new DataTransfer())
      try {
        await start.dispatchEvent('dragstart', { dataTransfer })
        await frame()
        const point = await end.evaluate(el => { const r = el.getBoundingClientRect(); return { clientX: r.x + 40, clientY: r.y + 4 } })
        await end.dispatchEvent('dragover', { dataTransfer, ...point })
        await expect.poll(() => end.evaluate(el => !!el.closest('.drop-before')), { timeout: 1600 }).toBe(true)
        await end.dispatchEvent('drop', { dataTransfer, ...point })
        await start.dispatchEvent('dragend', { dataTransfer })
      } finally { await dataTransfer.dispose() }
    } else await start.dragTo(end, { targetPosition: { x: 40, y: 4 } })
    await frame()
  }
  const refresh = async (event: string) => {
    const reply = page.waitForResponse('**/client/state')
    f.hub.events.send(event, { id: guild, guild_id: guild })
    await (await reply).finished()
    await frame()
  }
  const path = `/client/guilds/${guild}/channels`
  await rewriteState(page, s => {
    for (const r of rows) s.channels.push(r.type === 4 ? { ...r, type: 4, parent_id: null } : { ...r, type: 0 })
    return s
  })
  await page.route('**/client/guilds/*/channels', async route => {
    const req = route.request()
    if (req.method() !== 'PATCH' || new URL(req.url()).pathname !== path) return route.abort()
    const moves: Move[] = req.postDataJSON()
    const n = writes.push(moves)
    if (n === 1) await gate.promise
    const channels = []
    for (const m of moves) {
      const live = row(m.id)
      if (!live || (live.position === m.position && (m.parent_id === undefined || live.parent_id === m.parent_id))) continue
      live.position = m.position
      if (m.parent_id !== undefined) live.parent_id = m.parent_id
      channels.push({ ...live })
    }
    await route.fulfill({ json: { channels } })
  })
  await f.go(page, `#/c/${f.demo.website.id}`)
  await locate(c).waitFor()
  if (second === 'drag') {
    await drop(c, a)
    await expect.poll(() => writes.length, { timeout: 1800 }).toBe(1)
    await drop(b, a)
  } else {
    await page.locator('.side-title').click()
    await page.getByRole('menuitem', { name: 'Server Settings', exact: true }).click()
    await button('Channels').click()
    await button(`Edit ${a.name}`).waitFor()
    await button(`Move ${c.name} up`).click()
    await expect.poll(() => writes.length, { timeout: 1800 }).toBe(1)
    if (second === 'repeat') await button(`Move ${c.name} up`).click()
    else expect(await button(`Move ${b.name} down`).isDisabled()).toBe(true)
  }
  await frame()
  const release = async () => {
    const done = page.waitForResponse(r => r.request().method() === 'PATCH').then(r => r.finished())
    gate.resolve()
    await done
    await page.waitForTimeout(600)
    await frame()
  }
  const told = async () => {
    const text = await page.evaluate(() => document.body.innerText)
    return [ACCESS, 'Berry is already last. Nothing was moved.'].filter(words => text.includes(words))
  }
  const close = async () => {
    gate.resolve()
    await page.unrouteAll({ behavior: 'wait' })
    await page.context().close()
  }
  return { page, rows, kids, writes, refresh, release, told, close }
}

for (const [input, change] of cases) test.skipIf(!behaviour)(`queued ${input} after ${change}`, async () => {
  const x = await setup(input === 'drag' ? 'drag' : 'repeat')
  try {
    expect(x.writes.length).toBe(1)
    if (change === 'snapshot') await x.refresh('GUILD_CREATE')
    if (change === 'same access') await x.refresh('ACCESS_CHANGED')
    if (change === 'changed access') {
      // Still allowed, but not the access the gesture was made with.
      for (const r of x.rows) r.permissions = '24'
      await x.refresh('ACCESS_CHANGED')
    }
    await x.release()
    if (change === 'changed access') {
      expect(x.writes.length).toBe(1)
      expect(await x.told()).toEqual([ACCESS])
    } else {
      await expect.poll(() => x.writes.length).toBe(2)
      expect(await x.told()).toEqual([])
    }
  } finally { await x.close() }
}, 25_000)

test.skipIf(!behaviour)('Berry, last by a move of Cherry that is still on its way, cannot be moved down', async () => {
  const x = await setup('last')
  try {
    await x.release()
    expect(x.writes.length).toBe(1)
    expect(await x.told()).toEqual([])
  } finally { await x.close() }
}, 25_000)
