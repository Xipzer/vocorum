// "changed themes and the active agent indicators disappeared lol?" (Xipz, 6 Dec). A working thread's
// mark in the channel list (its pink pip, data-thread-activity) stays drawn, in its colour and apart from
// the list behind it, through every theme and colour theme picked in Appearance, and after Settings
// closes. Synthetic threads on a test hub; a computer, both engines.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'
import { waitFor } from './helpers.ts'

let f: Fold
let id = ''
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const starter = await f.demo.website.send('A task that runs')
  const thread = await starter.startThread({ name: 'running-task' })
  await thread.send('Ready')
  id = thread.id
  await waitFor(() => Boolean(f.hub.sessions.summaryOf(id)))
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

// The pip as drawn: its colour, its size, and the list's colour behind it.
const pip = (p: Page, id: string) => p.evaluate((id) => {
  const row = document.querySelector<HTMLElement>(`.sidebar [data-nav="${id}"][data-thread-row]`)
  if (!row) return null
  const after = getComputedStyle(row, '::after')
  let el: HTMLElement | null = row, behind = 'rgba(0, 0, 0, 0)'
  while (el && /rgba\(0, 0, 0, 0\)|transparent/.test(behind)) { behind = getComputedStyle(el).backgroundColor; el = el.parentElement }
  return { activity: row.dataset['threadActivity'] ?? null, colour: after.backgroundColor, width: parseFloat(after.width), height: parseFloat(after.height), behind }
}, id)

test.skipIf(!ready)('a computer: a working thread keeps its mark through every theme and colour theme', async () => {
  const p = await f.page('desktop')
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-header').first().waitFor()
    const feed = f.hub.sessions.activity
    const epoch = feed.hello('workstation')
    feed.report('workstation', { epoch, seq: 1, threads: [{ id, running: true, workers: false, waiting: false }] })
    const drawn = async (when: string) => {
      await expect.poll(async () => (await pip(p, id))?.activity).toBe('busy')
      const got = (await pip(p, id))!
      expect(got.width, when).toBeGreaterThan(0)
      expect(got.height, when).toBeGreaterThan(0)
      expect(got.colour, when).not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/)
      expect(got.colour, when).not.toBe(got.behind)
    }
    await drawn('before any change')
    await p.locator('.user-audio').getByRole('button', { name: 'Open settings' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Appearance$/ }).click()
    await p.locator('.settings-themes').first().waitFor()
    for (const group of ['Theme', 'Colour theme']) {
      const radios = p.getByRole('radiogroup', { name: group }).getByRole('radio')
      const n = await radios.count()
      expect(n, group).toBeGreaterThan(1)
      for (let i = 0; i < n; i++) {
        const radio = radios.nth(i)
        const name = await radio.evaluate((r) => r.closest('label')?.innerText.trim() ?? String(r.getAttribute('value')))
        await radio.locator('xpath=ancestor::label[1]').click()
        await drawn(`${group} ${name}`)
      }
    }
    await p.keyboard.press('Escape')
    await p.locator('.settings-layer').waitFor({ state: 'detached' })
    await drawn('after Settings closed')
  } finally { await p.context().close() }
}, 120_000)
