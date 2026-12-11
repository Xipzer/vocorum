// The Discord copy switch in settings, for the hub's owner: Server settings has "Copy
// conversations to Discord" (on asks first, with a soft red Turn on); channel and thread settings
// have Same as the hub / channel (saying its value now), On and Off. Someone else sees none of it.
// FOLD_SHOTS takes them in both themes, desktop and phone.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const copy = () => f.hub.discordCopy.current
async function serverSettings(size: 'desktop' | 'phone' = 'desktop', theme: 'vocorum' | 'dark' = 'vocorum') {
  const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {})
  await f.go(p, `#/c/${f.demo.website.id}`)
  if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.side-title').click()
  await p.locator('.sheet-item', { hasText: 'Server settings' }).click()
  // A phone's settings are a full page named Settings.
  const dialog = size === 'phone' ? p.locator('.settings-layer') : p.getByRole('dialog', { name: 'Server settings' })
  // A phone may open on the list of pages: then the overview is picked.
  await dialog.waitFor()
  const nav = dialog.getByRole('button', { name: 'Overview', exact: true })
  if (size === 'phone' && (await nav.isVisible().catch(() => false))) await nav.click()
  return { p, dialog }
}
async function channelSettings(id: string, size: 'desktop' | 'phone' = 'desktop', theme: 'vocorum' | 'dark' = 'vocorum') {
  const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {})
  await f.go(p, `#/c/${id}`)
  // A phone has no More button in the header: the title's tap opens the channel's page, whose More opens the same sheet.
  if (size === 'phone') { await p.locator('.chat-header .chat-title').first().tap(); await p.getByRole('button', { name: 'More options' }).tap() }
  else await p.locator('.chat-header button[aria-label="More"]').first().click()
  await p.locator('.sheet-item', { hasText: /Edit (channel|thread)/ }).click()
  const dialog = size === 'phone' ? p.locator('.settings-layer') : p.getByRole('dialog', { name: 'Channel settings' })
  // A phone may open on the list of pages: then the overview is picked.
  await dialog.waitFor()
  const nav = dialog.getByRole('button', { name: 'Overview', exact: true })
  if (size === 'phone' && (await nav.isVisible().catch(() => false))) await nav.click()
  return { p, dialog }
}
const radio = (d: ReturnType<Page['locator']>, name: string | RegExp) => d.getByRole('radio', { name })

test.skipIf(!behaviour)('Server settings: the hub’s switch; on asks first, Cancel keeps it off, Turn on sets it; off at once', async () => {
  await f.hub.discordCopy.set('hub', false)
  const { p, dialog } = await serverSettings()
  const sw = dialog.getByRole('switch', { name: 'Copy conversations to Discord' })
  await sw.waitFor()
  expect(await dialog.getByText('Off: messages stay on your own machines. On: every message here, pasted passwords included, is also stored by Discord.').count()).toBe(1)
  await sw.click()
  const ask = dialog.getByRole('alertdialog', { name: 'Copy to Discord' })
  await ask.getByRole('button', { name: 'Cancel' }).click()
  expect(copy().hub).toBe(false)
  await sw.click()
  expect(await ask.getByRole('button', { name: 'Turn on' }).getAttribute('class')).toContain('soft-danger')
  await ask.getByRole('button', { name: 'Turn on' }).click()
  await expect.poll(() => copy().hub).toBe(true)
  // The hub has it before its answer reaches the page; the switch moves when the answer lands.
  await expect.poll(() => sw.getAttribute('aria-checked')).toBe('true')
  await sw.click()
  await expect.poll(() => copy().hub).toBe(false)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('channel and thread settings: Same as (with its value now), On after a confirm, Off, and back to following', async () => {
  await f.hub.discordCopy.set('hub', false)
  const { p, dialog } = await channelSettings(f.demo.website.id)
  await radio(dialog, /Same as the/).waitFor()
  expect(await dialog.locator('.settings-radio', { hasText: 'Same as the' }).innerText()).toMatch(/Same as the (hub|category)\s+Currently off/)
  expect(await radio(dialog, /Same as the/).isChecked()).toBe(true)
  await dialog.locator('.settings-radio', { hasText: /^On$/ }).click()
  await dialog.getByRole('alertdialog', { name: 'Copy to Discord' }).getByRole('button', { name: 'Turn on' }).click()
  await expect.poll(() => copy().channels[f.demo.website.id]).toBe(true)
  await dialog.locator('.settings-radio', { hasText: /^Off$/ }).click()
  await expect.poll(() => copy().channels[f.demo.website.id]).toBe(false)
  await dialog.locator('.settings-radio', { hasText: 'Same as the' }).click()
  await expect.poll(() => f.demo.website.id in copy().channels).toBe(false)
  await p.context().close()
  // A thread follows its channel, and says so.
  await f.hub.discordCopy.set(f.demo.kimaki.id, true)
  const t = await channelSettings(f.demo.thread.id)
  await t.dialog.locator('.settings-radio', { hasText: 'Same as the channel' }).waitFor()
  expect(await t.dialog.locator('.settings-radio', { hasText: 'Same as the channel' }).innerText()).toMatch(/Currently on/)
  await t.p.context().close()
  await f.hub.discordCopy.set(f.demo.kimaki.id, null)
}, 60_000)

test.skipIf(!behaviour)('someone who is not the hub’s owner sees none of it', async () => {
  const { p, dialog } = await serverSettings()
  await p.route('**/client/state', async (r) => {
    const answer = await r.fetch()
    await r.fulfill({ response: answer, json: { ...(await answer.json()), hub_owner: false } })
  })
  await p.reload()
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.side-title').click()
  await p.locator('.sheet-item', { hasText: 'Server settings' }).click()
  await dialog.getByText('Server overview').first().waitFor()
  expect(await dialog.getByRole('switch', { name: 'Copy conversations to Discord' }).count()).toBe(0)
  await p.context().close()
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const)
  for (const size of ['desktop', 'phone'] as const)
    test.skipIf(!stills)(`stills: the hub and channel settings, ${size}, ${theme} theme`, async () => {
      await f.hub.discordCopy.set('hub', false)
      const s = await serverSettings(size, theme)
      await s.dialog.getByRole('switch', { name: 'Copy conversations to Discord' }).scrollIntoViewIfNeeded()
      await s.dialog.getByRole('switch', { name: 'Copy conversations to Discord' }).click()
      await s.dialog.getByRole('alertdialog', { name: 'Copy to Discord' }).waitFor()
      await still(s.p, `copy-server-${size}-${theme}`)
      await s.p.context().close()
      const c = await channelSettings(f.demo.website.id, size, theme)
      await c.dialog.locator('.settings-radio', { hasText: 'Same as the' }).scrollIntoViewIfNeeded()
      await still(c.p, `copy-channel-${size}-${theme}`)
      await c.p.context().close()
    }, 90_000)
