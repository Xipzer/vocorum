// Machines carries the service alert. Its Services tab counts what failed, is scheduled and is stopped, each a
// filter that goes at zero, including while the tab stays open; what failed stands first, its action beside it.
// FOLD_SHOTS=after takes stills of three states, in both themes.

import { openDashboardTab } from './dashboard-tab.ts'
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
  await p.locator('.machines-button').waitFor()
}

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!behaviour)(`${size}: Machines shows the alert, Services shows counts and live changes`, async () => {
    const p = await f.page(size)
    try {
      await scene('failing')
      await panel(p, size)
      const button = p.locator('.machines-button')
      const alert = button.locator('.count-badge')
      expect(await alert.innerText()).toBe('2')
      expect(await alert.evaluate(el => {
        const icon = el.parentElement!.querySelector('svg')!.getBoundingClientRect(), badge = el.getBoundingClientRect()
        return badge.left + badge.width / 2 > icon.left + icon.width / 2 && badge.top + badge.height / 2 > icon.top + icon.height / 2
      })).toBe(true)
      expect(await button.getAttribute('aria-label')).toBe('Machines: 2 failed, 3 healthy services')
      expect(await p.locator('.services-button, .scheduled-button').count()).toBe(0)
      const tab = await openDashboardTab(p, 'Services', size === 'phone')
      const counts = tab.locator('.service-counts')
      const filters = async () => (await counts.locator('.filter-chip').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
      expect(await filters()).toEqual(['2 failed'])
      expect(await counts.getAttribute('aria-label')).toBe('Services: 2 failed, 3 healthy')
      expect(await tab.locator('.service-broken .service-line > b').allInnerTexts()).toEqual(['backfill', 'price-feed'])
      await scene('normal')
      await expect.poll(filters).toEqual(['1 stopped'])
      await scene('healthy')
      await expect.poll(filters).toEqual([])
      expect(await counts.getAttribute('aria-label')).toBe('Services: 5 healthy')
      expect(await alert.count()).toBe(0)
      fs.writeFileSync(state, JSON.stringify({ units: [failing('a.service')] }))
      await f.hub.sessions.services.poll()
      await expect.poll(filters).toEqual(['1 failed'])
      expect(await alert.innerText()).toBe('1')
      await tab.locator('.service-broken').waitFor()
    } finally { await p.context().close() }
  }, 90_000)
}

test.skipIf(!stills)('stills: Machines and Services in three states, both themes, a desktop and a phone', async () => {
  for (const size of ['desktop', 'phone'] as const) {
    for (const theme of ['vocorum', 'dark'] as const) {
      const p = await f.page(size, { theme })
      try {
        await scene('normal')
        await panel(p, size)
        await openDashboardTab(p, 'Services', size === 'phone')
        for (const name of Object.keys(SCENES) as Scene[]) {
          await scene(name)
          const want = SCENES[name].filter((u) => u.SubState === 'running').length
          await expect.poll(() => p.locator('.service-counts').getAttribute('aria-label'), { timeout: 5000 }).toContain(`${want} healthy`)
          await p.waitForTimeout(300)
          await p.mouse.move(0, 0)
          await p.locator('.machines-panel').screenshot({ path: path.join(shots, `services-${name}-${size}-${theme}.png`), animations: 'disabled' })
        }
      } finally {
        await p.context().close()
      }
    }
  }
}, 180_000)
