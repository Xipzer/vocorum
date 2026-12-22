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
    const panel = p.locator('.machines-panel'), none = panel.getByText('No account usage reported')
    await panel.getByRole('tab', { name: 'Usage' }).tap()
    await expect.poll(() => held.length).toBeGreaterThan(0)
    await panel.getByRole('status', { name: 'Loading accounts' }).waitFor()
    said.push(String(await none.count()))
    held.shift()!('fail')
    await panel.getByRole('alert').waitFor()
    expect(await panel.getByRole('alert').innerText()).toContain('Could not load the accounts.')
    said.push(String(await none.count()))
    await panel.getByRole('button', { name: 'Try again' }).tap()
    await expect.poll(() => held.length).toBeGreaterThan(0)
    held.shift()!('none')
    await none.waitFor()
    expect(said).toEqual(['0', '0'])
    expect(await panel.getByRole('alert').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
