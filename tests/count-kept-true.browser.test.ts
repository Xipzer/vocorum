// The counts of a page that stays open are those of a page opened now. A mention can come and go without a new message:
// its message is deleted, or an edit puts the name in or takes it out. And the dot for new pins is still there when the
// page is opened again.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 60_000)
afterAll(async () => { await f?.stop() })

const badge = (p: Page, id: string) => p.locator(`.channel-list [data-nav="${id}"] .badge`)

test.runIf(ready)('a mention that is deleted, edited in or edited out is counted as the hub counts it', async () => {
  const at = await f.demo.kimaki.threads.create({ name: 'Harbour lamps' })
  await at.send('The lamps are lit.')
  const p = await f.page('desktop')
  let asked = 0
  p.on('request', (r) => { if (r.url().includes('/client/inbox')) asked++ })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  const me = `<@${f.owner}>`, one = await at.send(`${me} which lamp first?`), two = await at.send(`${me} and the pier?`)
  await badge(p, at.id).getByText('2', { exact: true }).waitFor()
  await one.delete()
  await badge(p, at.id).getByText('1', { exact: true }).waitFor()
  await two.edit('The pier is done.')
  await badge(p, at.id).waitFor({ state: 'detached' })
  await two.edit(`The pier is done, ${me}.`)
  await badge(p, at.id).getByText('1', { exact: true }).waitFor()
  const three = await at.send('The reef is next.')
  await (await pairedDevice(f.hub, 'elsewhere')).json(`/client/channels/${at.id}/messages/bulk-delete`, { method: 'POST', json: { message_ids: [two.id, three.id] } })
  await badge(p, at.id).waitFor({ state: 'detached' })

  // An answer that grows as it is written, in a chat that has a mention: not one question for each edit.
  await at.send(`${me} look here`)
  await badge(p, at.id).getByText('1', { exact: true }).waitFor()
  const growing = await at.send('Tide'), before = asked
  for (let i = 0; i < 6; i++) await growing.edit(`Tide ${'in and out '.repeat(i + 1)}`)
  await p.locator(`.channel-list [data-nav="${at.id}"]`).click()
  await p.getByText('in and out in and out in and out in and out in and out in and out').first().waitFor()
  expect(asked).toBe(before)
  await p.context().close()
}, 60_000)

test.runIf(ready)('the dot for new pins outlasts the page, until the pins are looked at', async () => {
  const at = await f.demo.kimaki.threads.create({ name: 'Harbour ropes' })
  const m = await at.send('Coil them to the left.')
  const p = await f.page('desktop')
  await f.go(p, `#/c/${at.id}`)
  const pins = p.locator('.chat-header').getByRole('button', { name: 'Pinned Messages' })
  await m.pin()
  await expect.poll(() => pins.getAttribute('aria-description')).toBe('New pins')
  await p.reload()
  await expect.poll(() => pins.getAttribute('aria-description').catch(() => null)).toBe('New pins')
  // Unpinned while nobody was here: looking at the list is enough.
  await p.goto('about:blank')
  await m.unpin()
  await f.go(p, `#/c/${at.id}`)
  await pins.click()
  await expect.poll(() => pins.getAttribute('aria-description')).toBeNull()
  await p.context().close()
}, 60_000)
