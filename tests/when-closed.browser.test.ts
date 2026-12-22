// A time picked in the dialog, the dialog closed while it is being saved, and the hub refuses: he is told where he is.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { await f?.stop() })

test.skipIf(!behaviour)('a refusal after the dialog is closed comes as a notice, and in the dialog while it is open', async () => {
  const id = f.demo.kimaki.id
  const p = await f.page('desktop')
  let answer = () => {}
  try {
    await p.route('**/client/schedules', async (r) => {
      if (r.request().method() !== 'POST') return r.fallback()
      await new Promise<void>((go) => { answer = go })
      await r.fulfill({ status: 400, json: { error: 'You can keep 100 scheduled messages. Remove one to add another.' } })
    })
    await f.go(p, `#/c/${id}`)
    await p.locator('.composer textarea').first().fill('A message for later')
    const dialog = p.getByRole('dialog', { name: 'Schedule message' })
    const schedule = async () => {
      await p.getByRole('button', { name: 'Add to message' }).click()
      await p.getByRole('menuitem', { name: 'Schedule message' }).click()
      await p.getByRole('menuitem', { name: 'Pick a time' }).click()
      const asked = p.waitForRequest((r) => r.url().endsWith('/client/schedules') && r.method() === 'POST')
      await dialog.getByRole('button', { name: 'Schedule', exact: true }).click()
      await asked
    }
    const notice = p.locator('.snackbar[role=alert]')
    await schedule()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await dialog.waitFor({ state: 'detached' })
    answer()
    await expect.poll(() => notice.innerText().catch(() => '')).toContain('You can keep 100 scheduled messages.')
    await notice.waitFor({ state: 'detached', timeout: 20_000 })
    await schedule()
    answer()
    await expect.poll(() => dialog.innerText()).toContain('You can keep 100 scheduled messages.')
    expect(await notice.count()).toBe(0)
  } finally { answer(); await p.context().close() }
}, 60_000)
