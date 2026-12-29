// Dismissing that a login ends within a day also hid that it had ended: both were one alert, so his agents stood still unsaid.
import { expect, test } from 'vitest'
import { ready, startFold } from './fold-kit.ts'

test.skipIf(!ready)('a login that has ended is told also to who dismissed that it was about to', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop')
    let ended = false
    const at = Date.now()
    await p.route((u) => u.pathname === '/client/state', async (route) => {
      const response = await route.fetch(), state = await response.json()
      const news = { id: 'made-up', at, name: 'Claude 2', provider: 'Claude', machines: ['desk'], ...(!ended && { ends_at: at + 3_600_000, ends_about: true }) }
      await route.fulfill({ response, json: { ...state, login_news: [news] } })
    })
    const open = async () => {
      await p.reload()
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.keyboard.press('Control+i')
      await p.locator('.inbox-panel').getByRole('tab', { name: /^For you/ }).click()
    }
    await open()
    const panel = p.locator('.inbox-panel')
    await panel.getByText('Claude 2 ends within a day').waitFor()
    await panel.getByRole('button', { name: /^Dismiss Claude 2/ }).click({ force: true })
    await panel.getByText('Claude 2 ends within a day').waitFor({ state: 'detached' })
    await p.waitForTimeout(500)
    await open()
    await p.waitForTimeout(1500)
    expect(await panel.getByText('Claude 2 ends within a day').count()).toBe(0)
    ended = true
    await open()
    await panel.getByText('Claude 2 has ended').waitFor()
  } finally { await f.stop() }
}, 90_000)
