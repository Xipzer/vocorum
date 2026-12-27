// The hub on a laptop alone: among the first steps its owner is offered to keep it awake, once, and one press takes it back.
// It is never on by itself, and nobody else, nor a computer that always runs, is asked.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

const SHOTS = process.env['HUB_SCREENSHOTS']
let f: Fold, home: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  home = (await f.hub.twin.simulateChannelCreate({ guildId: f.hub.options.config.guildId, name: 'alone', type: 0 })).id
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`${size}: offered, turned on, and off again in one press`, async () => {
  const p = await f.page(size)
  let on = false, refuses = false
  const asked: string[] = []
  try {
    await rewriteState(p, (state) => ({ ...state, hub_owner: true, first_steps: true, agent: 'connected', machines: ['studio-mac'], general_agent: { channel_id: home, machine: 'studio-mac' }, hub_computer: { kind: 'Mac', sleeps: true } }))
    await p.route('**/client/setup/awake', async (r) => {
      asked.push(r.request().method())
      if (r.request().method() === 'PUT') {
        if (refuses) return r.fulfill({ status: 500, json: { error: 'no' } })
        on = r.request().postDataJSON().on
      }
      await r.fulfill({ json: { can: true, on, sleeps: true } })
    })
    await f.go(p, `#/c/${home}`)
    const step = p.locator('.welcome-awake')
    await step.waitFor()
    expect(asked.every((method) => method === 'GET')).toBe(true)
    await p.waitForTimeout(400)
    if (SHOTS) await p.screenshot({ path: `${SHOTS}/awake-${size}.png` })
    const place = () => step.evaluate((el) => [el, el.querySelector('button')!].map((e) => { const b = e.getBoundingClientRect(); return [b.x, b.width, b.height].map(Math.round) }))
    const before = await place()
    refuses = true
    await step.getByRole('button', { name: 'Turn on' }).click()
    await expect.poll(() => step.innerText()).toContain('That did not work')
    refuses = false
    await step.getByRole('button', { name: 'Turn on' }).click()
    await step.getByRole('button', { name: 'Turn off' }).waitFor()
    expect(on).toBe(true)
    if (SHOTS) await p.screenshot({ path: `${SHOTS}/awake-on-${size}.png` })
    expect((await place())[1]).toEqual(before[1])
    await step.getByRole('button', { name: 'Turn off' }).click()
    await step.getByRole('button', { name: 'Turn on' }).waitFor()
    expect(on).toBe(false)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('not offered beside a second computer, on one that always runs, or to a member', async () => {
  const base = { hub_owner: true, first_steps: true, agent: 'connected', machines: ['studio-mac'], hub_computer: { kind: 'Mac', sleeps: true } }
  for (const other of [{ machines: ['studio-mac', 'desk'] }, { hub_computer: { kind: 'Mac', sleeps: false } }, { hub_owner: false }]) {
    const p = await f.page('phone')
    let asked = 0
    try {
      await rewriteState(p, (state) => ({ ...state, ...base, general_agent: { channel_id: home, machine: 'studio-mac' }, ...other }))
      await p.route('**/client/setup/awake', (r) => { asked++; return r.fulfill({ json: { can: true, on: false, sleeps: true } }) })
      await f.go(p, `#/c/${home}`)
      await p.locator('.channel-start').waitFor()
      await p.waitForTimeout(500)
      expect(asked).toBe(0)
      expect(await p.locator('.welcome-awake').count()).toBe(0)
    } finally { await p.context().close() }
  }
}, 60_000)
