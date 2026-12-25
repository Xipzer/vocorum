// Agents: the first heading stands equally far under the tabs, whichever tab he turns to.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { openDashboardTab } from './dashboard-tab.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, broken = '', asks = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  asks = (await f.demo.kimaki.threads.create({ name: 'Which palette' })).id
  broken = (await f.demo.kimaki.threads.create({ name: 'Copy the charts' })).id
}, 120_000)
afterAll(async () => { await f?.stop() })

const TABS = ['Today', 'Running', 'Waiting', 'Failed', 'Scheduled'] as const
for (const [size, touch] of [['desktop', false], ['phone', true], ['wide phone', true]] as const) test.skipIf(!behaviour)(`${size}: five tabs, one place for the first heading`, async () => {
  const p = await f.page(size === 'wide phone' ? { width: 820, height: 1100 } : size, {}, touch ? { ios: true, touch: true } : {})
  try {
    await p.route('**/client/routines', (r) => r.fulfill({ json: { machines: [{ machine: 'workstation', updated_at: Date.now(), routines: [{ id: 'r1', prompt: 'Nightly copy', schedule: 'Every morning at 9', channel_id: f.demo.kimaki.id, thread_id: null, agent: 'build', model: null, next_run: new Date(Date.now() + 3_600_000).toISOString(), status: 'active' }] }] } }))
    await p.route('**/client/overview*', async (r) => {
      const reply = await (await r.fetch()).json(), session = (id: string, title: string, state: string, more = {}) => ({ id, title, state, ...more, project: 'kimaki', machine: null, since: new Date().toISOString() })
      await r.fulfill({ json: { ...reply, sessions: [session(f.demo.thread.id, 'Fix footer on short turns', 'busy'), session(broken, 'Copy the charts', 'failed'), session(asks, 'Which palette', 'waiting', { ask: { type: 'question', text: 'Which palette should I use?' } })] } })
    })
    await f.go(p, touch ? '#/channels' : `#/c/${f.demo.kimaki.id}`)
    const at: Record<string, number> = {}
    for (const tab of TABS) {
      const panel = await openDashboardTab(p, tab, touch)
      const head = panel.locator('.panel-body :is(h3, .panel-section)').first()
      await head.waitFor()
      await p.waitForTimeout(500)
      at[tab] = await head.evaluate((el) => {
        const words = document.createRange()
        words.selectNodeContents(el)
        const r = words.getBoundingClientRect(), bar = el.closest('.side-panel')!.querySelector('.dashboard-tabs')!.getBoundingClientRect()
        return Math.round((r.top + r.bottom) / 2 - bar.bottom)
      })
    }
    expect(at).toEqual({ Today: 31, Running: 31, Waiting: 31, Failed: 31, Scheduled: 31 })
  } finally { await p.context().close() }
}, 90_000)
