// The Discord copy switch in settings, for the hub's owner: Server settings has "Copy
// conversations to Discord" (on asks first, with a soft red Turn on); channel and thread settings
// have Same as the hub / channel (saying its value now), On and Off. Someone else sees none of it.
// FOLD_SHOTS takes them in both themes, desktop and phone.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const copy = () => f.hub.discordCopy.current
async function serverSettings(size: 'desktop' | 'phone' = 'desktop', theme: 'vocorum' | 'dark' = 'vocorum') {
  const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {})
  await f.go(p, `#/c/${f.demo.website.id}`)
  if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.side-title').click()
  await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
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
  await p.locator('.sheet-item', { hasText: /Edit (Channel|Thread)/ }).click()
  const dialog = size === 'phone' ? p.locator('.settings-layer') : p.getByRole('dialog', { name: 'Channel settings' })
  // A phone may open on the list of pages: then the overview is picked.
  await dialog.waitFor()
  const nav = dialog.getByRole('button', { name: 'Overview', exact: true })
  if (size === 'phone' && (await nav.isVisible().catch(() => false))) await nav.click()
  return { p, dialog }
}
const radio = (d: ReturnType<Page['locator']>, name: string | RegExp) => d.getByRole('radio', { name })

test.skipIf(!behaviour)('the first steps ask before copying, wait for the hub, and report a failed change', async () => {
  const p = await f.page('phone', {}, { ios: true })
  const answer = Promise.withResolvers<void>()
  try {
    await rewriteState(p, s => ({ ...s, machines: [], agent: 'none' }))
    const writes: boolean[] = []
    await p.route('**/client/discord-copy', async route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { hub: false, channels: {} } })
      writes.push(route.request().postDataJSON().copy)
      await answer.promise
      if (writes.length === 2) return route.fulfill({ status: 403, json: { error: 'Could not change copying' } })
      return route.fulfill({ json: { hub: writes.at(-1), channels: {} } })
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const draft = p.locator('.composer textarea').first()
    await draft.fill('Keep this draft')
    const steps = p.locator('.channel-start .welcome-steps')
    const sw = steps.getByRole('switch', { name: 'Copy conversations to Discord' })
    const ask = steps.getByRole('alertdialog', { name: 'Copy to Discord' })
    await sw.click()
    expect(await ask.isVisible()).toBe(true)
    await ask.getByRole('button', { name: 'Cancel' }).click()
    expect(writes).toEqual([])
    expect(await sw.isChecked()).toBe(false)
    await sw.click()
    await ask.getByRole('button', { name: 'Turn on' }).click()
    await expect.poll(() => writes.length).toBe(1)
    expect(await sw.isChecked()).toBe(false)
    expect(await sw.isDisabled()).toBe(true)
    answer.resolve()
    await expect.poll(() => sw.isChecked()).toBe(true)
    await sw.click()
    await steps.getByRole('alert').waitFor()
    expect(await sw.isChecked()).toBe(true)
    await sw.click()
    await expect.poll(() => sw.isChecked()).toBe(false)
    expect(writes).toEqual([true, false, false])
    expect(await draft.inputValue()).toBe('Keep this draft')
  } finally { answer.resolve(); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a server manager without hub ownership can see the welcome but not the copy setting', async () => {
  const p = await f.page('desktop')
  try {
    await rewriteState(p, s => ({ ...s, channels: [], threads: [], hub_owner: false }))
    let reads = 0
    await p.route('**/client/discord-copy', r => { reads++; return r.fulfill({ json: { hub: false, channels: {} } }) })
    await p.goto(f.origin)
    const steps = p.locator('.welcome-steps')
    // Invite people is a step in the browser and in the app (Add a device is the app's alone).
    await steps.getByRole('button', { name: /Invite people/ }).click({ trial: true })
    expect(reads).toBe(0)
    expect(await steps.getByRole('switch').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the welcome keeps the copy decision reachable on a short phone', async () => {
  await f.hub.discordCopy.set('hub', false)
  const p = await f.page('phone', {}, { ios: true })
  try {
    await p.setViewportSize({ width: 320, height: 568 })
    await rewriteState(p, s => ({ ...s, channels: [], threads: [] }))
    await p.goto(`${f.origin}/#/`)
    const welcome = p.locator('.welcome')
    const sw = welcome.getByRole('switch')
    await sw.waitFor()
    expect((await welcome.getByRole('heading').boundingBox())!.y).toBeGreaterThanOrEqual(0)
    await sw.tap()
    const cancel = welcome.getByRole('button', { name: 'Cancel' })
    await cancel.scrollIntoViewIfNeeded()
    // A locator tap would scroll the control back even if frame pinning
    // had just moved it away. Check a real hit after the scroll settles.
    const point = await cancel.evaluate(async el => {
      await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
      const b = el.getBoundingClientRect()
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    })
    expect(point.y).toBeLessThan(p.viewportSize()!.height)
    await p.touchscreen.tap(point.x, point.y)
    await cancel.waitFor({ state: 'detached' })
    expect(copy().hub).toBe(false)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a delayed first-steps read cannot undo a newer change made in Server settings', async () => {
  const p = await f.page('desktop')
  const release = Promise.withResolvers<void>(), started = Promise.withResolvers<void>()
  let first = true
  try {
    await rewriteState(p, s => ({ ...s, machines: [], agent: 'none' }))
    await p.route('**/client/discord-copy', async route => {
      if (first) {
        first = false
        started.resolve()
        await release.promise
      }
      await route.fulfill({ json: { hub: route.request().method() === 'GET', channels: {} } })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await started.promise
    await p.locator('.side-title').click()
    await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
    const settings = p.getByRole('dialog', { name: 'Server settings' })
    const sw = settings.getByRole('switch', { name: 'Copy conversations to Discord' })
    await sw.click()
    await expect.poll(() => sw.isChecked()).toBe(false)
    const reply = p.waitForResponse('**/client/discord-copy')
    release.resolve()
    await (await reply).finished()
    await p.keyboard.press('Escape')
    await settings.waitFor({ state: 'detached' })
    const welcome = p.locator('.welcome-steps').getByRole('switch')
    await welcome.click({ trial: true })
    expect(await welcome.isChecked()).toBe(false)
  } finally { release.resolve(); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a parent enabled elsewhere cannot silently start copying when a channel follows again', async () => {
  const room = f.demo.website.id
  await f.hub.discordCopy.set('hub', false)
  await f.hub.discordCopy.set(room, false)
  const { p, dialog } = await channelSettings(room)
  try {
    const follow = dialog.locator('.settings-radio', { hasText: 'Same as the' })
    expect(await follow.innerText()).toContain('Currently off')
    const writes: unknown[] = []
    p.on('request', r => {
      if (r.url().endsWith('/client/discord-copy') && r.method() === 'PUT') writes.push(r.postDataJSON())
    })
    await f.hub.discordCopy.set('hub', true)
    await follow.click()
    const ask = dialog.getByRole('alertdialog', { name: 'Copy to Discord' })
    expect(await ask.isVisible()).toBe(true)
    await ask.getByRole('button', { name: 'Cancel' }).click()
    expect(writes).toEqual([])
    expect(copy().channels[room]).toBe(false)
    await follow.click()
    await ask.getByRole('button', { name: 'Follow' }).click()
    await expect.poll(() => room in copy().channels).toBe(false)
    expect(writes).toEqual([{ scope: room, copy: null }])
    expect(await f.hub.discordCopy.copies(room)).toBe(true)
  } finally {
    await p.context().close()
    await f.hub.discordCopy.set(room, null)
    await f.hub.discordCopy.set('hub', false)
  }
}, 60_000)

test.skipIf(!behaviour)('thread consent follows the hub decision when only the grandparent has an override', async () => {
  const parent = f.demo.kimaki
  const id = f.demo.thread.id
  const category = parent.parentId!
  await f.hub.discordCopy.set('hub', true)
  await f.hub.discordCopy.set(category, false)
  expect(await f.hub.discordCopy.copies(id)).toBe(true)
  await f.hub.discordCopy.set(id, false)
  const { p, dialog } = await channelSettings(id)
  try {
    const follow = dialog.locator('.settings-radio', { hasText: 'Same as the channel' })
    expect(await follow.innerText()).toContain('Currently on')
    await follow.click()
    await dialog.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click()
    expect(copy().channels[id]).toBe(false)
  } finally {
    await p.context().close()
    await f.hub.discordCopy.set(id, null)
    await f.hub.discordCopy.set(category, null)
    await f.hub.discordCopy.set('hub', false)
  }
}, 60_000)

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
  await dialog.getByRole('alertdialog', { name: 'Copy to Discord' }).getByRole('button', { name: 'Follow' }).click()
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
  await rewriteState(p, state => ({ ...state, hub_owner: false }))
  await p.reload()
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.side-title').click()
  await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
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
