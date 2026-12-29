// Machines > Usage opened before its accounts are here: it loads, it says why not, and only an answer says there are none.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

test.skipIf(!behaviour)('Usage loads, then says why not, and only an answer says there is none', async () => {
  const p = await f.page('phone', {})
  try {
    const said: string[] = [], held: Array<(how: 'fail' | 'none') => void> = []
    await p.route('**/client/usage/plans', (r) => new Promise<void>((done) => {
      held.push((how) => void (how === 'fail' ? r.fulfill({ status: 503, json: { error: 'busy' } }) : r.fulfill({ json: { accounts: [] } })).then(done))
    }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header .menu').first().tap()
    await p.locator('.machines-button').first().tap()
    const panel = p.locator('.machines-panel'), none = panel.getByText('No AI plan connected')
    await panel.getByRole('tab', { name: 'Usage' }).tap()
    await expect.poll(() => held.length).toBeGreaterThan(0)
    await panel.getByRole('status', { name: 'Loading accounts' }).waitFor()
    said.push(String(await none.count()))
    held.shift()!('fail')
    await panel.getByRole('alert').waitFor()
    expect(await panel.getByRole('alert').innerText()).toContain("Couldn't load the accounts.")
    said.push(String(await none.count()))
    await panel.getByRole('button', { name: 'Retry' }).tap()
    await expect.poll(() => held.length).toBeGreaterThan(0)
    held.shift()!('none')
    await none.waitFor()
    expect(said).toEqual(['0', '0'])
    expect(await panel.getByRole('alert').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

const account = { id: 'claude:sam', provider: 'Claude', kind: 'plan', name: 'Max', account: 'sam@example.test', machines: ['alpha'], status: 'ok', threads: [], read_at: Date.now(),
  limits: [{ id: '5h', label: '5-hour', used: 40, window: 18_000_000, resets_at: Date.now() + 9_000_000 }] }

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`the Usage page, ${size}: opened again it has at once what it read, and what failed is read again once the hub is back`, async () => {
  const p = await f.page(size, {})
  try {
    let answer: 'fail' | 'say' | 'hold' = 'fail'
    const page = p.locator('.chat.usage'), note = page.getByRole('alert'), row = page.locator(size === 'phone' ? '.pl .settings-item.opens:not([aria-hidden] *)' : '.pl-account'), off = page.getByText('Counting is off', { exact: true })
    const back = () => p.evaluate(() => window.dispatchEvent(new Event('vocorum:resumed')))
    const held = async () => { while (answer === 'hold') await new Promise((d) => setTimeout(d, 50)) }
    await p.route('**/client/usage/plans', async (r) => {
      await held()
      await (answer === 'fail' ? r.fulfill({ status: 503, json: { error: 'busy' } }) : r.fulfill({ json: { accounts: [account] } })).catch(() => {})
    })
    await p.route('**/client/x/usage/report*', async (r) => {
      await held()
      await (answer === 'fail' ? r.fulfill({ status: 503, json: { error: 'busy' } }) : r.continue()).catch(() => {})
    })
    // It has counted once: a page that never did has no range to choose.
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    for (const on of [true, false]) expect(await p.evaluate((on) => fetch('/client/x/usage/state', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on }) }).then((r) => r.status), on)).toBe(200)
    await f.go(p, '#/x/usage')
    await note.waitFor()
    answer = 'say'
    await back()
    await row.waitFor()
    // What is counted was asked for with it, and failed with it.
    await page.getByRole('tab', { name: 'Activity' }).click()
    await off.waitFor()
    expect(await note.count()).toBe(0)
    // Another range that cannot be read does not stand there with the numbers of this one.
    answer = 'fail'
    await page.getByRole('radio', { name: '30 days' }).click()
    await note.waitFor()
    expect(await off.count()).toBe(0)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    answer = 'hold'
    await f.go(p, '#/x/usage')
    await row.waitFor()
    await page.getByRole('tab', { name: 'Activity' }).click()
    await off.waitFor()
    answer = 'say'
  } finally { await p.context().close() }
}, 60_000)
