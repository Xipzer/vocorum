// The app opened again with no address (its window closed, the computer started) is where it was closed:
// each server's last chat, as Discord. Before, it was always the first channel of the server.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })
const title = (p: Page) => p.locator('.chat .chat-header').first().innerText().then((t) => t.split('\n').join(' '))
const again = async (p: Page) => {
  const context = p.context()
  await p.close()
  const next = await context.newPage()
  next.setDefaultTimeout(10_000)
  await next.goto(`${f.origin}/`)
  await next.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  return next
}

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: closed in a thread, it opens on it; when the thread is gone, on the server's first channel`, async () => {
  const thread = await f.demo.website.threads.create({ name: `left here ${size}` })
  await thread.send('The words he was reading')
  let p = await f.page(size)
  await f.go(p, `#/c/${thread.id}`)
  await p.getByText('The words he was reading').first().waitFor()
  p = await again(p)
  await p.locator('.chat').getByText('The words he was reading').first().waitFor({ state: 'attached' })
  expect(await title(p)).toContain(`left here ${size}`)
  // A phone opens on its list, that row the open one.
  if (size === 'phone') expect(await p.locator('.sidebar.open').count()).toBe(1)
  else {
    // Back to the start from another chat is that chat still.
    await p.locator(`.sidebar [data-nav="${f.demo.kimaki.id}"]`).click()
    await expect.poll(() => title(p)).toContain('kimaki')
    await p.goBack()
    await expect.poll(() => title(p)).toContain(`left here ${size}`)
  }
  await f.go(p, `#/c/${thread.id}`)
  await thread.delete()
  p = await again(p)
  await expect.poll(() => title(p)).toContain('general')
  expect(await p.getByText('unavailable').count()).toBe(0)
  await p.context().close()
}, 60_000)
