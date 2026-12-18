// MES0129: hovering a message's time shows its whole date and time in the app's tooltip, as on
// Discord: the head's time of any message, edited or not, and the time a follow-on message shows
// on hover. On a computer.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let first = ''
let second = ''

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  // The channel's own first message heads the group; the one sent next follows on under it.
  first = (await f.demo.website.messages.fetch({ limit: 50 })).last()!.id
  second = (await f.demo.website.send('The footer follows tomorrow.')).id
}, 60_000)
afterAll(async () => { if (behaviour) await f.stop() })

const tip = (p: Page) => p.locator('.tip:not(.out)').innerText({ timeout: 2000 }).catch(() => null)
// What Discord's <t:…:F> stamp says for the same moment, in the page's own language. The app follows the
// device unless the Time format setting says otherwise (Settings > Appearance): with 'auto' both read the
// page's own language, so the test holds whatever the test browser's locale is.
const whole = (p: Page, iso: string) => p.evaluate((iso) => new Date(iso).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' }), iso)
const sent = async (id: string) => (await f.demo.website.messages.fetch(id)).createdAt.toISOString()

test.skipIf(!behaviour)('a message head\'s time and a follow-on message\'s time show the whole date and time', async () => {
  const p = await f.page('desktop', { timeFormat: 'auto' })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator(`#m-${first} .message-head .message-time`).hover()
  await expect.poll(() => tip(p)).toBe(await whole(p, await sent(first)))
  // The follow-on message: its time shows on hover, and hovering it says the same.
  await p.mouse.move(900, 50)
  await p.locator(`#m-${second}`).hover()
  await p.locator(`#m-${second} .row-time`).hover()
  await expect.poll(() => tip(p)).toBe(await whole(p, await sent(second)))
  await p.context().close()
})
