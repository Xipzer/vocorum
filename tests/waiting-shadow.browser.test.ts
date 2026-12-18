import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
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

// Separate from the seekable stills: an uninterrupted tap, sampled by the
// browser itself, so a missing layer or a discontinuity isn't hidden by a seek.
async function motion(p: Page, dir: string, stage: string) {
  const trace = p.evaluate(() => new Promise<unknown[]>(resolve => {
    const steps: unknown[] = []
    let began = 0
    const tick = (t: number) => {
      if (!began) began = t
      const panel = document.querySelector('.wait-panel')
      steps.push({ t, clip: panel && getComputedStyle(panel).clipPath, count: document.querySelectorAll('.wait-panel').length,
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

// Seek the native transitions, including the very first sliver. This measures
// their real easing without changing the duration to suit the capture rate.
async function frames(p: Page, opening: boolean, dir?: string) {
  const chip = p.locator('.send-strip .strip-count')
  const panel = p.locator('.wait-panel')
  await p.evaluate(() => {
    const watch = new MutationObserver(() => {
      const el = document.querySelector('.wait-panel')
      if (!el) return
      const anims = el.parentElement!.getAnimations({ subtree: true }).filter(a => a instanceof CSSTransition && a.playState === 'running')
      if (!anims.length) return
      for (const a of anims) a.pause()
      watch.disconnect()
    })
    watch.observe(document.querySelector('.send-strip')!, { attributes: true, attributeFilter: ['data-open'], subtree: true })
  })
  await chip.tap()
  await panel.waitFor({ state: 'attached' })
  await settle(p)
  const samples = []
  const stage = opening ? 'open' : 'close'
  for (const fraction of dir ? [0, .04, .1, .2, .35, .5, .65, .8, .9, .96, .99] : [.1, .5, .9]) {
    const geometry = await panel.evaluate(async (el, t) => {
      const animations = el.parentElement!.getAnimations({ subtree: true }).filter(a => a.playState === 'paused')
      for (const a of animations) a.currentTime = Number(a.effect!.getTiming().duration) * t
      await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
      const r = (node: Element) => { const { left, top, width, height } = node.getBoundingClientRect(); return [left, top, width, height] }
      const lift = el.closest('.wait-lift')!, body = el.querySelector('.wait-body')!
      const css = getComputedStyle(el)
      const shade = lift.querySelector('.wait-shadow')!
      // Chromium serialises sub-pixel distances near the endpoint as 4e-5px.
      const [top, right, bottom, left] = css.clipPath.slice(6).split(' round')[0]!.split(/\s+/).map(parseFloat)
      const panel = el.getBoundingClientRect(), shadow = shade.getBoundingClientRect()
      const delta = Math.max(Math.abs(panel.top + top! - shadow.top), Math.abs(panel.left + (left ?? right ?? top)! - shadow.left),
        Math.abs(panel.bottom - (bottom ?? top)! - shadow.bottom), Math.abs(panel.right - (right ?? top)! - shadow.right))
      const radiusDelta = Math.abs(parseFloat(css.clipPath.split(' round ')[1]!) - parseFloat(getComputedStyle(shade).borderTopLeftRadius))
      return { t, durations: animations.map(a => Number(a.effect!.getTiming().duration)),
        delta, radiusDelta, shadow: r(shade), hit: getComputedStyle(shade).pointerEvents,
        panel: r(el), lift: r(lift), chip: r(document.querySelector('.strip-count')!), field: r(document.querySelector('.composer textarea')!),
        clip: css.clipPath, filter: getComputedStyle(lift).filter, body: getComputedStyle(body).clipPath, radius: css.borderRadius,
        opacity: getComputedStyle(body).opacity, rows: el.querySelectorAll('.queue-row').length }
    }, fraction)
    samples.push(geometry)
    if (dir) await p.screenshot({ path: path.join(dir, `${stage}-${Math.round(fraction * 100)}.png`), caret: 'hide' })
  }
  if (dir) fs.writeFileSync(path.join(dir, `${stage}.json`), JSON.stringify(samples, null, 2))
  await panel.evaluate(el => { for (const a of el.parentElement!.getAnimations({ subtree: true })) if (a.playState === 'paused') a.play() })
  if (opening) await panel.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).filter(a => a instanceof CSSTransition).map(a => a.finished)))
  else await panel.waitFor({ state: 'detached' })
  for (const row of samples) {
    expect(row.durations.length).toBeGreaterThan(0)
    expect(row.delta).toBeLessThan(0.5)
    expect(row.radiusDelta).toBeLessThan(0.1)
    expect(row.hit).toBe('none')
    expect(row.filter).toBe('none')
    expect(row.chip).toEqual(samples[0]!.chip)
    expect(row.rows).toBe(3)
    expect(row.opacity).toBe('1')
  }
}

for (const theme of ['vocorum', 'dark']) for (const reduced of [false, true]) {
  test.skipIf(!behaviour)(`waiting lift: phone app over chat, ${theme}, ${reduced ? 'reduced' : 'motion'}`, async () => {
    const p = await f.page('phone', { theme, 'vocorum:hint:hold-send': '1' }, { touch: true, ios: true })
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
      await rewriteState(p, state => ({ ...state, features: ['delivery', 'message-nonce'] }))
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
      await p.locator('.send-strip').getByText('3 waiting', { exact: true }).waitFor()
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
        expect(await panel.evaluate(el => el.parentElement!.getAnimations({ subtree: true }).filter(a => a instanceof CSSTransition).length)).toBe(0)
        await chip.tap()
      } else await frames(p, false, dir || undefined)
      await panel.waitFor({ state: 'detached' })
      if (dir) await p.screenshot({ path: path.join(dir, 'rest.png') })
      if (dir && !reduced) await motion(p, dir, 'tap-open')
      else await chip.tap()
      await panel.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).filter(a => a instanceof CSSTransition).map(a => a.finished)))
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
