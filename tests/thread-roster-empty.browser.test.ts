// A thread he has left shows no roster (Leave thread: his hub keeps it in left_threads), nor does one
// whose members he may not see. The empty list then reads as the lists it stands in for: on a phone
// and an iPad its line sits in a member card, as every member group there does, and the card lines up
// with the "Thread members" head; on a computer the line starts where the head's words do. Nothing
// else is said: the viewer's own device and place ("Desktop · here") is not a member of anything.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, MODES, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

// Where the empty state lies against its head: the left edge of the head's words and of the card
// (or, with no card, of the line's words), and what the panel says under the head.
const measure = (p: Page) =>
  p.evaluate(() => {
    const panel = document.querySelector('.members-panel, .channel-panel')!
    const head = [...panel.querySelectorAll<HTMLElement>('.panel-section')].find((el) => el.textContent?.trim() === 'Thread members')!
    const words = (el: Element) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return Math.round(range.getBoundingClientRect().left)
    }
    const line = [...panel.querySelectorAll<HTMLElement>('*')].find((el) => el.childElementCount === 0 && el.textContent?.trim() === 'Member list unavailable')!
    const card = line.closest('.member-card')
    const body = head.parentElement!
    return {
      inCard: Boolean(card),
      edge: (card ? Math.round(card.getBoundingClientRect().left) : words(line)) - words(head),
      said: [...body.children].slice([...body.children].indexOf(head) + 1).map((el) => el.textContent?.trim()).filter(Boolean),
    }
  })

// A thread he joined and then left, as Leave thread does.
const left = async (name: string) => {
  const thread = await f.demo.kimaki.threads.create({ name })
  await thread.send('Started.')
  const owner = await pairedDevice(f.hub)
  const me = `/client/channels/${thread.id}/thread-members/@me`
  expect((await owner.fetch(me, { method: 'PUT' })).status).toBe(204)
  expect((await owner.fetch(me, { method: 'DELETE' })).status).toBe(204)
  return thread.id
}

for (const [mode, app] of MODES) {
  test.skipIf(!behaviour)(`phone: a left thread's Members tab is one card under its head (as ${mode})`, async () => {
    const id = await left(`Empty phone ${mode}`)
    const p = await f.page({ width: 390, height: 844 }, {}, { touch: true, ...app })
    try {
      await f.go(p, `#/c/${id}`)
      await p.locator('.chat-header .chat-title').tap()
      await p.locator('.channel-panel').getByRole('tab', { name: 'Members' }).tap()
      await p.getByText('Member list unavailable').waitFor()
      expect(await measure(p)).toEqual({ inCard: true, edge: 0, said: ['Member list unavailable'] })
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`iPad: a left thread's Members tab is one card under its head (as ${mode})`, async () => {
    const id = await left(`Empty iPad ${mode}`)
    const p = await f.page({ width: 820, height: 1180 }, {}, { touch: true, ...app })
    try {
      await f.go(p, `#/c/${id}`)
      await p.locator('.chat-header .chat-title').tap()
      await p.locator('.channel-panel').getByRole('tab', { name: 'Members' }).tap()
      await p.getByText('Member list unavailable').waitFor()
      expect(await measure(p)).toEqual({ inCard: true, edge: 0, said: ['Member list unavailable'] })
    } finally { await p.context().close() }
  }, 60_000)
}

test.skipIf(!behaviour)("computer: a left thread's member column starts its line where the head's words start", async () => {
  const id = await left('Empty desktop')
  const p = await f.page()
  try {
    await f.go(p, `#/c/${id}`)
    const toggle = p.locator('.chat-header button[aria-label="Members"]')
    if (!(await p.locator('.members-panel').isVisible())) await toggle.click()
    await p.locator('.members-panel').getByText('Member list unavailable').waitFor()
    expect(await measure(p)).toEqual({ inCard: false, edge: 0, said: ['Member list unavailable'] })
  } finally { await p.context().close() }
}, 60_000)
