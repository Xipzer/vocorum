// A press the hub refuses says what was not done, never the hub's own terms.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { await f?.stop() })

test.skipIf(!behaviour)('a pin the hub refuses is named, with a reason only where it is one', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Refusals' })
  const { id } = await thread.send('A message to pin')
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${thread.id}`)
    const row = p.locator(`#m-${id}`)
    await row.waitFor()
    let answer = { status: 500, error: 'Internal error' }
    await p.route(/\/client\/channels\/\d+(\/pins\/\d+|\/messages\/\d+)?$/, (r) => r.request().method() === 'GET' ? r.fallback() : r.fulfill({ status: answer.status, json: { error: answer.error } }))
    const said = p.locator('.snackbar[role=alert]')
    const pin = async () => {
      await row.click({ button: 'right' })
      await p.locator('.sheet-item, [role=menuitem]').filter({ hasText: /^Pin Message$/ }).click()
      await p.locator('.sheet-item, [role=menuitem], button').filter({ hasText: /^Pin$/ }).first().click()
    }
    await pin()
    await expect.poll(() => said.innerText().catch(() => '')).toMatch(/^The message was not pinned\.\s*$/)
    answer = { status: 404, error: 'Unknown message' }
    await pin()
    await expect.poll(() => said.innerText().catch(() => '')).toContain('The message was not pinned. It is no longer there.')
    expect(await p.locator('body').innerText()).not.toMatch(/Internal error|Unknown message/)
  } finally { await p.context().close() }
}, 60_000)
