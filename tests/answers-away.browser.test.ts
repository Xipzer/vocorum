// An agent's buttons while its machine is not connected: a press could reach nobody ("didn't respond in time", and it
// is not kept). They are off, with that under them, and on again when the machine is back.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, id = '', done = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const button = (label: string, custom_id: string, disabled = false) => ({ type: 2, style: 3, label, custom_id, disabled })
  const say = async (content: string, components: unknown[]) => (await f.demo.website.send({ content, components } as never)).id
  done = await say('Ship the first tide table?', [{ type: 1, components: [button('Shipped', 'old', true)] }])
  id = await say('Ship the tide table?', [
    { type: 1, components: [button('Ship it', 'ship'), { type: 2, style: 5, label: 'Open the page', url: 'https://example.com/tides' }] },
    { type: 1, components: [{ type: 3, custom_id: 'when', placeholder: 'When?', options: [{ label: 'Now', value: 'now' }, { label: 'Tomorrow', value: 'tomorrow' }] }] },
  ])
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)('buttons of an agent whose machine is away are off and say so, until it is back', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const row = p.locator(`#m-${id}`), ship = row.getByRole('button', { name: 'Ship it' }), when = row.locator('.select-trigger')
    await ship.waitFor()
    const state = async () => ({ ship: await ship.isEnabled(), when: await when.isEnabled(), said: await p.locator('.answers-away').allInnerTexts() })
    expect(await state()).toEqual({ ship: true, when: true, said: [] })
    // Gone for a moment, as when its Kimaki starts anew: nothing goes off and on again.
    await f.demo.bot.destroy()
    await p.waitForTimeout(3000)
    expect(await state()).toEqual({ ship: true, when: true, said: [] })
    await expect.poll(state, { timeout: 25_000 }).toEqual({ ship: false, when: false, said: ['Workstation is offline'] })
    expect(await row.getByRole('link', { name: 'Open the page' }).count()).toBe(1)
    // A question that is answered has nothing to wait for.
    expect(await p.locator(`#m-${done} .answers-away`).count()).toBe(0)
    if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/away.png`, animations: 'disabled' })
    await f.demo.bot.login(f.demo.credential)
    await expect.poll(state, { timeout: 15_000 }).toEqual({ ship: true, when: true, said: [] })
  } finally { await p.context().close() }
}, 90_000)
