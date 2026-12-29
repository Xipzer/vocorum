// A message he scheduled could not be sent while he was away. Only the list of scheduled messages said so, and the chat itself.
import { expect, test } from 'vitest'
import { behaviour, ready, shots, startFold } from './fold-kit.ts'

test.skipIf(!ready || !behaviour)('a scheduled message that was not sent stands in the Inbox, and opens where it can be sent again', async () => {
  const f = await startFold()
  try {
    const at = Date.now() - 2 * 86_400_000
    await f.hub.store.db.execute({ sql: `INSERT INTO schedules (id, user_id, kind, channel_id, content, status, next_at, last_run_at, last_result, created_at) VALUES ('made-up', ?, 'message', ?, 'The boat leaves at nine.', 'failed', NULL, ?, 'You cannot write here', ?)`,
      args: [f.owner, f.demo.website.id, at, at - 1000] })
    for (const size of ['desktop', 'phone'] as const) {
      const p = await f.page(size, {}, size === 'phone' ? { touch: true } : undefined)
      if (size === 'phone') await f.go(p, '#/inbox')
      else {
        await f.go(p, `#/c/${f.demo.kimaki.id}`)
        await p.keyboard.press('Control+i')
        await p.locator('.inbox-panel').getByRole('tab', { name: /^For you/ }).click()
      }
      const row = p.locator(size === 'phone' ? '.notifications' : '.inbox-panel').getByText(/was not sent/).first()
      await row.waitFor()
      expect(await p.locator('.notif, .need-card').filter({ hasText: 'was not sent' }).locator('.notif-ago, .ov-age').textContent()).toBe('2d')
      await p.waitForTimeout(600)
      await p.screenshot({ path: `${shots}/unsent-alert-${size}.png` })
      if (size === 'phone') await row.tap()
      else await row.click()
      await p.getByText(/Not sent/).first().waitFor()
      await p.getByRole('button', { name: 'Send now' }).waitFor()
      await p.context().close()
    }
  } finally { await f.stop() }
}, 120_000)
