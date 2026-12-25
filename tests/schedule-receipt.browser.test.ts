import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice, type TestDevice } from './helpers.ts'

let f: Fold, owner: TestDevice
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  owner = await pairedDevice(f.hub, 'receipt-test')
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

for (const mode of ['once', '201', '202', '206', 'time', 'flags', 'viewer', 'done', 'repeat', 'zone', 'delivery']) {
  test.skipIf(!behaviour)(`schedule receipt: ${mode}`, async () => {
    const p = await f.page('desktop')
    const id = f.demo.kimaki.id, draft = `@silent Sample ${mode}`
    const box = p.locator('.composer textarea').first()
    const repeat = mode === 'repeat' || mode === 'zone'
    const accepted = mode === 'once' || mode === 'repeat'
    let posts = 0, messages = 0
    const errors: Error[] = []
    p.on('pageerror', e => errors.push(e))
    try {
      await p.route('**/client/channels/*/messages', r => {
        if (r.request().method() !== 'POST') return r.fallback()
        messages++
        return r.abort()
      })
      await p.route('**/client/schedules', async r => {
        if (r.request().method() !== 'POST') return r.fallback()
        posts++
        const body = r.request().postDataJSON()
        expect(body).toMatchObject({ channel_id: id, kind: 'message', content: `Sample ${mode}`, flags: 4096 })
        expect(Boolean(body.cron && body.zone)).toBe(repeat)
        // Only the disposable Hub receives this future create. Change one field
        // on the way back and retain the actual row for the success controls.
        const row = await owner.json('/client/schedules', { method: 'POST', json: body })
        if (mode === 'time') row.next_at += 7_200_000
        if (mode === 'flags') row.flags = 0
        if (mode === 'viewer') row.user_id = '991011'
        if (mode === 'delivery') row.delivery = 'queue'
        if (mode === 'zone') row.zone = row.zone === 'UTC' ? 'Asia/Tokyo' : 'UTC'
        if (mode === 'done') Object.assign(row, { status: 'done', next_at: null, last_run_at: body.at + 11, last_result: 'posted 90001' })
        await r.fulfill({ status: Number(mode) || 200, json: row })
      })
      await f.go(p, `#/c/${id}`)
      await box.fill(draft)
      await p.getByRole('button', { name: 'Add to message' }).click()
      await p.getByRole('menuitem', { name: 'Schedule message' }).click()
      await p.getByRole('menuitem', { name: repeat ? 'Pick a time' : /In 1 hour/ }).click()
      if (repeat) {
        const dialog = p.getByRole('dialog', { name: 'Schedule message' })
        await dialog.locator('select').first().selectOption('daily')
        await dialog.getByRole('button', { name: 'Schedule', exact: true }).click()
      }
      const confirmation = p.getByText(/^(Message scheduled for |Scheduled: )/)
      await (accepted ? confirmation : p.getByText(/^Could not confirm the schedule\./)).first().waitFor()
      expect(await confirmation.count()).toBe(accepted ? 1 : 0)
      const stored = await p.evaluate(id => localStorage.getItem(`draft:${localStorage.getItem('input:active')}:${id}`) ?? '', id)
      expect([await box.inputValue(), stored]).toEqual(Array(2).fill(accepted ? '' : draft))
      expect([posts, messages, errors]).toEqual([1, 0, []])
    } finally { await p.context().close() }
  }, 60_000)
}

test.skipIf(!behaviour)('a schedule whose answer was lost goes again by itself and is made once', async () => {
  const p = await f.page('desktop')
  const id = f.demo.kimaki.id, words = 'Sample lost'
  const attempts: string[] = []
  try {
    await p.route('**/client/schedules', async r => {
      if (r.request().method() !== 'POST') return r.fallback()
      attempts.push(r.request().postDataJSON().attempt)
      if (attempts.length > 1) return r.continue()
      await r.fetch()
      await r.abort()
    })
    await f.go(p, `#/c/${id}`)
    await p.locator('.composer textarea').first().fill(words)
    await p.getByRole('button', { name: 'Add to message' }).click()
    await p.getByRole('menuitem', { name: 'Schedule message' }).click()
    await p.getByRole('menuitem', { name: /In 1 hour/ }).click()
    await p.getByText(/^Message scheduled for /).first().waitFor({ timeout: 40_000 })
    expect(attempts).toEqual([expect.any(String), attempts[0]])
    expect((await owner.json('/client/schedules')).schedules.filter((s: { content: string }) => s.content === words)).toHaveLength(1)
  } finally { await p.context().close() }
}, 60_000)
