// Services in the user panel is the bell's control: the same size, hit area, spacing and hover. A red
// count on its top-right corner for what needs attention (failed or restarting), the bell's own
// badge; the quiet grey one (Scheduled's on the rail) on its bottom-right for what is healthy
// (running, or a timer waiting). Each is hidden at 0. A desktop and a phone.
// FOLD_SHOTS=after takes stills of three states, in both themes.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, shots, startFold, stills, type Fold } from './fold-kit.ts'

let f: Fold
let state: string

const unit = (id: string, extra: Record<string, unknown> = {}) => ({ Id: id, Description: '', LoadState: 'loaded', ActiveState: 'active', SubState: 'running', Result: 'success', MainPID: 4100, NRestarts: 0, FragmentPath: path.join(os.homedir(), '.config/systemd/user', id), WorkingDirectory: '', UnitFileState: 'enabled', ActiveEnterTimestamp: new Date(Date.now() - 3_600_000).toISOString(), InactiveEnterTimestamp: '', ExecMainStartTimestamp: '', Triggers: '', ...extra })
const failing = (id: string) => unit(id, { ActiveState: 'failed', SubState: 'failed', Result: 'exit-code', MainPID: 0 })
const stopped = (id: string) => unit(id, { ActiveState: 'inactive', SubState: 'dead', MainPID: 0 })
// normal: some healthy, one stopped and none failing; healthy: all of them; failing: two of five.
const SCENES = {
  normal: [unit('web-api.service'), unit('price-feed.service'), unit('indexer.service'), stopped('backfill.service')],
  healthy: [unit('web-api.service'), unit('price-feed.service'), unit('indexer.service'), unit('backfill.service'), unit('notifier.service')],
  failing: [unit('web-api.service'), failing('price-feed.service'), unit('indexer.service'), failing('backfill.service'), unit('notifier.service')],
} as const
type Scene = keyof typeof SCENES

beforeAll(async () => {
  if (!ready) return
  state = path.join(fs.mkdtempSync(path.join(process.env['TMPDIR'] ?? '/tmp', 'services-badges-')), 'systemctl.json')
  process.env['FAKE_SYSTEMCTL_STATE'] = state
  process.env['VOCORUM_SYSTEMCTL'] = path.resolve(import.meta.dirname, 'fake-systemctl.mjs')
  fs.writeFileSync(state, JSON.stringify({ units: SCENES.normal }))
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

async function scene(name: Scene) {
  fs.writeFileSync(state, JSON.stringify({ units: SCENES[name] }))
  await f.hub.sessions.services.poll()
}

const panel = async (p: Page, size: 'desktop' | 'phone') => {
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.user-panel > .services-button').waitFor()
}

// Where a control and its counts sit, relative to the control's box.
const drawn = (p: Page, button: string) => p.locator(`.user-panel > ${button}`).evaluate((b) => {
  const r = b.getBoundingClientRect(), s = getComputedStyle(b)
  const glyph = b.querySelector('svg')!.getBoundingClientRect()
  const badge = (q: string) => {
    const e = b.querySelector(q)
    if (!e) return null
    const x = e.getBoundingClientRect(), c = getComputedStyle(e)
    return { text: e.textContent, dx: Math.round(x.left - r.left), dy: Math.round(x.top - r.top), w: Math.round(x.width), h: Math.round(x.height), radius: c.borderTopLeftRadius, fill: c.backgroundColor, ring: c.boxShadow }
  }
  return { w: Math.round(r.width), h: Math.round(r.height), fill: s.backgroundColor, color: s.color, radius: s.borderTopLeftRadius, glyph: [Math.round(glyph.left - r.left), Math.round(glyph.top - r.top), Math.round(glyph.width)], top: badge('.num:not(.quiet)'), bottom: badge('.num.quiet'), label: b.getAttribute('aria-label') }
})

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!behaviour)(`${size}: Services is the bell's control, red count top right, the quiet count bottom right`, async () => {
    const p = await f.page(size)
    // Two routines: Scheduled has a quiet count of its own beside it.
    await p.route('**/client/routines', (r) => r.fulfill({ json: { machines: [{ machine: 'workstation', updated_at: Date.now(), routines: ['r1', 'r2'].map((id) => ({ id, prompt: id, schedule: '0 9 * * 1 (UTC)', channel_id: '', thread_id: null, agent: 'build', model: null, next_run: new Date(Date.now() + 86_400_000).toISOString(), status: 'active' })) }] } }))
    try {
      await scene('failing')
      await panel(p, size)
      const bell = await drawn(p, '.inbox-button')
      await expect.poll(() => drawn(p, '.services-button').then((d) => d.label), { timeout: 5000 }).toBe('Services: 2 failed, 3 healthy')
      const services = await drawn(p, '.services-button')
      // The same control: size, corners, glyph place, and no fill of its own at rest.
      expect([services.w, services.h, services.radius, services.glyph, services.fill, services.color]).toEqual([bell.w, bell.h, bell.radius, bell.glyph, bell.fill, bell.color])
      // Red on the top-right corner where the bell has its count, the same badge.
      expect(services.top!.text).toBe('2')
      if (bell.top) expect({ ...services.top!, text: '' }).toEqual({ ...bell.top, text: '' })
      // The quiet badge: the same shape and size on the bottom-right, mirrored about the glyph's middle,
      // and the same fill and ink as Scheduled's quiet count on the rail (one badge, not a copy).
      expect(services.bottom!.text).toBe('3')
      expect([services.bottom!.w, services.bottom!.h, services.bottom!.radius, services.bottom!.dx, services.bottom!.ring]).toEqual([services.top!.w, services.top!.h, services.top!.radius, services.top!.dx, services.top!.ring])
      expect(services.bottom!.dy - services.top!.dy).toBe(22)
      // Placed by kind, not by icon: Scheduled's quiet count sits where Services' does, bottom right.
      await expect.poll(() => drawn(p, '.scheduled-button').then((d) => d.bottom?.text)).toBe('2')
      const scheduled = await drawn(p, '.scheduled-button')
      expect(scheduled.top).toBeNull()
      expect([scheduled.bottom!.dx, scheduled.bottom!.dy, scheduled.bottom!.fill]).toEqual([services.bottom!.dx, services.bottom!.dy, services.bottom!.fill])
      const quiet = await p.evaluate(() => { const e = document.createElement('span'); e.className = 'count-badge num quiet'; document.body.append(e); const c = getComputedStyle(e); const v = [c.backgroundColor, c.color, c.font]; e.remove(); return v })
      const healthy = await p.locator('.user-panel > .services-button .num.quiet').evaluate((e) => { const c = getComputedStyle(e); return [c.backgroundColor, c.color, c.font] })
      expect(healthy).toEqual(quiet)
      expect(healthy[0]).not.toBe(services.top!.fill)
      // Hidden at 0, each.
      await scene('healthy')
      await expect.poll(() => drawn(p, '.services-button').then((d) => [d.top, d.bottom?.text, d.label]), { timeout: 5000 }).toEqual([null, '5', 'Services: 5 healthy'])
      fs.writeFileSync(state, JSON.stringify({ units: [failing('a.service')] }))
      await f.hub.sessions.services.poll()
      await expect.poll(() => drawn(p, '.services-button').then((d) => [d.top?.text, d.bottom, d.label]), { timeout: 5000 }).toEqual(['1', null, 'Services: 1 failed'])
      // Its click still opens the Services panel.
      const button = p.locator('.user-panel > .services-button')
      await (size === 'phone' ? button.tap() : button.click())
      await p.locator('.panel-section', { hasText: 'Needs attention' }).waitFor()
    } finally {
      await p.context().close()
    }
  }, 90_000)
}

test.skipIf(!stills)('stills: the user panel in three states, both themes, a desktop and a phone', async () => {
  for (const size of ['desktop', 'phone'] as const) {
    for (const theme of ['vocorum', 'dark'] as const) {
      const p = await f.page(size, { theme })
      try {
        await scene('normal')
        await panel(p, size)
        for (const name of Object.keys(SCENES) as Scene[]) {
          await scene(name)
          const want = SCENES[name].filter((u) => u.SubState === 'running').length
          await expect.poll(() => p.locator('.user-panel > .services-button .num.quiet').textContent(), { timeout: 5000 }).toBe(String(want))
          await p.waitForTimeout(300)
          await p.mouse.move(0, 0)
          await p.locator('.user-panel').screenshot({ path: path.join(shots, `services-${name}-${size}-${theme}.png`), animations: 'disabled' })
        }
      } finally {
        await p.context().close()
      }
    }
  }
}, 180_000)
