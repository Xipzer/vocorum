// "Stop the run" from a thread's menu, its computer not answering: nothing was said, and the run still looked busy.
// No answer is not stopped: the run stays as it is, the failure is said, and Try again asks once more.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

let f: Fold, id: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Long run' })
  id = t.id
  await t.send('-# ┣ read src/startup.ts')
  await waitFor(() => f.hub.sessions.summaryOf(id)?.state === 'busy')
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: a Stop nobody answered is said, the run stays, and Try again sends it again`, async () => {
  const p = await f.page(size, {}, size === 'phone' ? { ios: true } : {}), asked: unknown[] = []
  try {
    await p.route('**/client/commands', (r) => {
      asked.push(r.request().postDataJSON())
      return r.fulfill({ json: { interactionId: String(asked.length), acknowledged: asked.length > 1, type: asked.length > 1 ? 4 : null, data: null } })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    if (size === 'phone') await p.getByRole('button', { name: /Back|channels/i }).first().click()
    const row = p.locator(`[data-nav="${id}"][data-thread-activity="busy"]`).first()
    await row.waitFor()
    await row.click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Stop the run', exact: true }).or(p.locator('.sheet-item', { hasText: 'Stop the run' })).first().click()
    const said = p.locator('.snackbar', { hasText: 'The run did not stop. The bot did not answer.' }).first()
    await said.waitFor()
    if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/stop-${size}.png` })
    expect(await row.count()).toBe(1)
    await said.getByRole('button', { name: 'Try again' }).click()
    await expect.poll(() => asked.length).toBe(2)
    expect(asked[1]).toMatchObject({ channelId: id, name: 'abort' })
    await said.waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 60_000)
