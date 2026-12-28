import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import sharp from 'sharp'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
const samples = process.env['WAIT_FRAMES']
const draft = 'Keep this caption while checking the queue.'
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  // Text crosses the growing left and top edges. A blank chat hides a hard
  // shadow cutoff and a full-size layer darkening the still exposed rows.
  for (let i = 1; i <= 15; i++) await f.demo.thread.send(`Review ${i}: the harbour paths and the footbridge are marked on the map. Check the tide table.`)
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const settle = (p: Page) => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
const grown = (p: Page) => p.evaluate(() => Promise.all(document.querySelector('.wait-lift')!.getAnimations({ subtree: true }).map(a => a.finished)).then(() => {}))

// Separate from the seekable stills: an uninterrupted tap, sampled by the
// browser itself, so a missing layer or a discontinuity isn't hidden by a seek.
async function motion(p: Page, dir: string, stage: string) {
  const trace = p.evaluate(() => new Promise<unknown[]>(resolve => {
    const steps: unknown[] = []
    let began = 0
    const tick = (t: number) => {
      if (!began) began = t
      const panel = document.querySelector('.wait-panel')
      steps.push({ t, cuts: [...document.querySelectorAll('.wait-cut')].map(el => el.getBoundingClientRect().toJSON()), count: document.querySelectorAll('.wait-panel').length,
        open: panel?.hasAttribute('data-open'), rows: panel?.querySelectorAll('.queue-row').length,
        chip: document.querySelector('.strip-count')?.getBoundingClientRect().top })
      if (t - began > 600) resolve(steps)
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }))
  const start = Date.now(), frames: number[] = []
  await p.locator('.strip-count').tap()
  do {
    await p.screenshot({ path: path.join(dir, `${stage}-${frames.length}.png`), caret: 'hide' })
    frames.push(Date.now() - start)
  } while (frames.at(-1)! < 360)
  fs.writeFileSync(path.join(dir, `${stage}.json`), JSON.stringify({ frames, trace: await trace }))
}

type Box = [left: number, top: number, width: number, height: number]
/** The sides of a shape along which its rule is painted, looked for in the middle of each. (It is green.) */
async function ruled(p: Page, [left, top, width, height]: Box) {
  const png = await p.screenshot({ caret: 'hide' }), scale = (await sharp(png).metadata()).width! / p.viewportSize()!.width
  const middle = [left + width / 2 - 1, top + height / 2 - 1] as const
  const sides: Record<string, Box> = { left: [left - 1, middle[1], 3, 2], top: [middle[0], top - 1, 2, 3], right: [left + width - 2, middle[1], 3, 2], foot: [middle[0], top + height - 2, 2, 3] }
  const seen = await Promise.all(Object.entries(sides).map(async ([side, area]) => {
    const [x, y, w, h] = area.map((v) => Math.round(v * scale)) as Box
    const px = await sharp(png).extract({ left: x, top: y, width: w, height: h }).removeAlpha().raw().toBuffer()
    return Array.from({ length: px.length / 3 }, (_, i) => px.subarray(3 * i, 3 * i + 3)).some(([r, g, b]) => g! > 90 && g! > 1.7 * Math.max(r!, b!)) ? [side] : []
  }))
  return seen.flat()
}

// Seek its own moves, including the very first sliver. This measures
// their real easing without changing the duration to suit the capture rate.
async function frames(p: Page, opening: boolean, dir?: string) {
  const chip = p.locator('.send-strip .strip-count')
  const panel = p.locator('.wait-panel')
  await p.evaluate(() => {
    const watch = new MutationObserver(() => {
      const anims = document.querySelector('.wait-lift')?.getAnimations({ subtree: true }).filter(a => a.playState === 'running') ?? []
      if (!anims.length) return
      for (const a of anims) a.pause()
      watch.disconnect()
    })
    watch.observe(document.querySelector('.send-strip')!, { attributes: true, attributeFilter: ['data-open'], subtree: true })
  })
  await chip.tap()
  await panel.waitFor({ state: 'attached' })
  await settle(p)
  const samples = [], rules: string[][] = []
  const stage = opening ? 'open' : 'close'
  const green = await p.addStyleTag({ content: '.wait-lift { --line-raised: #0f0 }' })
  for (const fraction of dir ? [0, .04, .1, .2, .35, .5, .65, .8, .9, .96, .99] : [.1, .5, .9]) {
    const geometry = await panel.evaluate(async (el, t) => {
      const lift = el.closest('.wait-lift')!, body = el.querySelector('.wait-body')!
      const animations = lift.getAnimations({ subtree: true }).filter(a => a.playState === 'paused')
      for (const a of animations) a.currentTime = Number(a.effect!.getTiming().duration) * t
      await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
      const r = (node: Element) => { const { left, top, width, height } = node.getBoundingClientRect(); return [left, top, width, height] as [number, number, number, number] }
      const shade = lift.querySelector<HTMLElement>('.wait-shadow')!, cuts = [...lift.querySelectorAll('.wait-cut')].map(c => c.getBoundingClientRect())
      // What all the windows round it let show.
      const left = Math.max(...cuts.map(c => c.left)), top = Math.max(...cuts.map(c => c.top))
      // It is drawn from a box further in, by as much as it spreads.
      const of = r(shade), spread = parseFloat(getComputedStyle(shade).boxShadow.split(' ').at(-1)!), [x, y] = [spread * of[2] / shade.offsetWidth, spread * of[3] / shade.offsetHeight]
      const shadow = [of[0] - x, of[1] - y, of[2] + 2 * x, of[3] + 2 * y]
      const shape = [left, top, Math.min(...cuts.map(c => c.right)) - left, Math.min(...cuts.map(c => c.bottom)) - top] as [number, number, number, number]
      return { t, durations: animations.map(a => Number(a.effect!.getTiming().duration)),
        delta: Math.max(...shape.map((v, i) => Math.abs(v - shadow[i]!))), shape, shadow, hit: getComputedStyle(shade).pointerEvents,
        panel: r(el), lift: r(lift), chip: r(document.querySelector('.strip-count')!), field: r(document.querySelector('.composer textarea')!),
        filter: getComputedStyle(lift).filter,
        opacity: getComputedStyle(body).opacity, rows: el.querySelectorAll('.queue-row').length }
    }, fraction)
    samples.push(geometry)
    rules.push(await ruled(p, geometry.shape))
    if (dir) await p.screenshot({ path: path.join(dir, `${stage}-${Math.round(fraction * 100)}.png`), caret: 'hide' })
  }
  if (dir) fs.writeFileSync(path.join(dir, `${stage}.json`), JSON.stringify(samples, null, 2))
  await green.evaluate((el: Element) => el.remove())
  await p.evaluate(() => { for (const a of document.querySelector('.wait-lift')!.getAnimations({ subtree: true })) if (a.playState === 'paused') a.play() })
  if (opening) await grown(p)
  else await panel.waitFor({ state: 'detached' })
  for (const [i, row] of samples.entries()) {
    expect(row.durations.length).toBeGreaterThan(0)
    expect(row.delta).toBeLessThan(0.5)
    expect(rules[i], `${stage}, ${row.t} of its way`).toEqual(['left', 'top', 'right', 'foot'])
    // Nothing in it moves.
    expect(row.panel.map((v, n) => Math.round(v - row.lift[n]!))).toEqual([0, 0, 0, 0])
    expect(row.hit).toBe('none')
    expect(row.filter).toBe('none')
    expect(row.chip).toEqual(samples[0]!.chip)
    expect(row.rows).toBe(3)
    expect(row.opacity).toBe('1')
  }
}

for (const theme of ['vocorum', 'dark']) for (const reduced of [false, true]) {
  test.skipIf(!behaviour)(`waiting lift: phone app over chat, ${theme}, ${reduced ? 'reduced' : 'motion'}`, async () => {
    const p = await f.page('phone', { theme }, { touch: true, ios: true })
    const id = f.demo.thread.id, actions: string[] = []
    const session = { id, title: 'Harbour', state: 'busy', sendChoice: true, queued: 3, runStartedAt: Date.now() - 65_000, server_time_ms: Date.now() }
    const dir = samples && path.join(samples, `${engine}-${theme}-${reduced ? 'reduced' : 'motion'}`)
    if (dir) fs.mkdirSync(dir, { recursive: true })
    const queue = (auto = false) => ({ channel_id: id, total: 3, vouched: true, merge_auto: auto, reportedAt: Date.now(),
      items: ['Check the map next to the pier', 'Keep the harbour paths visible while drawing', 'Review the changes before lunch'].map((text, i) => ({ id: `item-${i}`, text, from: { kind: 'person', name: 'Morgan' }, queuedAt: Date.now() - (5 - i) * 60_000 })) })
    try {
      await p.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' })
      await p.addInitScript(() => {
        const native = WebSocket
        window.WebSocket = class extends native {
          constructor(url: string | URL, protocols?: string | string[]) {
            super(url, protocols)
            if (String(url).endsWith('/client/events')) Object.assign(window, { testEvents: this })
          }
        }
      })
      await rewriteState(p, state => ({ ...state, features: ['delivery', 'message-nonce'], tips: { off: 1 } }))
      await p.route('**/client/overview', r => r.fulfill({ json: { sessions: [session], machines: [], server_time_ms: Date.now() } }))
      await p.route(`**/client/threads/${id}/queue`, r => r.fulfill({ json: queue() }))
      await p.route(`**/client/threads/${id}/queue/actions`, async r => {
        const { action, item } = r.request().postDataJSON()
        actions.push(`${action}:${item}`)
        await p.evaluate(d => (window as unknown as { testEvents: WebSocket }).testEvents.dispatchEvent(new MessageEvent('message', {
          data: JSON.stringify({ t: 'THREAD_QUEUE', d }),
        })), queue(item === 'auto-on'))
        await r.fulfill({ json: { result: 'done' } })
      })
      await p.route(`**/client/channels/${id}/messages`, r => {
        if (r.request().method() === 'GET') return r.fallback()
        actions.push('message')
        return r.abort()
      })
      await f.go(p, `#/c/${id}`)
      await p.locator('.message', { hasText: 'Review 15:' }).last().waitFor()
      const field = p.locator('.composer textarea').first()
      await field.fill(draft)
      await field.blur()
      await p.evaluate(() => document.fonts.ready)
      f.hub.events.send('SESSION_STATE', session)
      const chip = p.locator('.send-strip .strip-count'), panel = p.locator('.wait-panel')
      await chip.waitFor()
      await p.locator('.send-strip').getByRole('button', { name: '3 queued' }).waitFor()
      await p.locator('.send-strip').getByText(/is working/).first().waitFor()
      await p.waitForTimeout(350)
      await settle(p)
      if (dir) await p.screenshot({ path: path.join(dir, 'idle.png') })
      if (reduced) await chip.tap()
      else await frames(p, true, dir || undefined)
      await p.locator('.wait-panel[data-open] .queue-row').last().waitFor()
      if (dir) await p.screenshot({ path: path.join(dir, 'full.png') })
      expect(await panel.locator('.queue-row').count()).toBe(3)
      if (reduced) {
        expect(await p.evaluate(() => document.querySelector('.wait-lift')!.getAnimations({ subtree: true }).length)).toBe(0)
        await chip.tap()
      } else await frames(p, false, dir || undefined)
      await panel.waitFor({ state: 'detached' })
      if (dir) await p.screenshot({ path: path.join(dir, 'rest.png') })
      if (dir && !reduced) await motion(p, dir, 'tap-open')
      else await chip.tap()
      await grown(p)
      const toggle = panel.locator('.queue-auto [role="switch"]')
      await toggle.tap()
      await expect.poll(() => actions, { timeout: 2000 }).toEqual(['merge:auto-on'])
      await expect.poll(() => toggle.getAttribute('aria-checked'), { timeout: 2000 }).toBe('true')
      if (dir && !reduced) {
        await motion(p, dir, 'tap-close')
        await panel.waitFor({ state: 'detached' })
        await chip.tap()
      }
      await field.tap()
      await panel.waitFor({ state: 'detached' })
      expect(await field.inputValue()).toBe(draft)
      expect(await chip.getAttribute('aria-expanded')).toBe('false')
      expect(await p.locator('.send-strip').innerText()).toContain('is working')
      expect(actions).toEqual(['merge:auto-on'])
    } finally { await p.context().close() }
  }, 35_000)
}
