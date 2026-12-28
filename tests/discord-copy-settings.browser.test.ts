// The Discord copy switch in settings, for the hub's owner: Server settings has "Copy
// conversations to Discord" (on asks first, with a soft red Turn on); channel and thread settings
// have Same as the hub / channel (saying its value now), On and Off. Someone else sees none of it.
// FOLD_SHOTS takes them in both themes, desktop and phone.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  // Something of Discord is on this hub: one message from there.
  await f.hub.store.db.execute("INSERT INTO message_origins (message_id, origin) VALUES (1, 'discord')")
}, 120_000)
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

for (const [what, without] of Object.entries({ 'no agent': { machines: [], agent: 'none' }, 'nothing of Discord': { discord: false } } as const)) test.skipIf(!behaviour)(`a hub with ${what} has nothing to copy with: the switch shows only where something is on`, async () => {
  const p = await f.page('desktop')
  let on = false
  try {
    await rewriteState(p, s => ({ ...s, ...without }) as typeof s)
    await p.route('**/client/discord-copy', r => r.fulfill({ json: { hub: on, channels: {} } }))
    const settings = p.getByRole('dialog', { name: 'Server settings' }), sw = p.getByRole('switch', { name: 'Copy conversations to Discord' })
    const open = async () => {
      await p.locator('.side-title').click()
      await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
      await settings.waitFor()
    }
    await f.go(p, `#/c/${f.demo.website.id}`)
    const read = p.waitForResponse('**/client/discord-copy')
    await open()
    await (await read).finished()
    await p.waitForTimeout(300)
    expect(await sw.count()).toBe(0)
    expect(await settings.innerText()).not.toContain('Discord')
    await p.keyboard.press('Escape')
    await settings.waitFor({ state: 'detached' })
    if (what === 'no agent') expect(await p.locator('.welcome-steps').innerText()).not.toContain('pasted passwords')
    on = true
    await open()
    await sw.waitFor()
    on = false
    // Turned off here, it stays where it is.
    await sw.click()
    await expect.poll(() => sw.isChecked()).toBe(false)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a machine that joins from Discord while the app is open brings the switch', async () => {
  const p = await f.page('desktop')
  try {
    await rewriteState(p, s => ({ ...s, discord: false, machine_bots: {} }))
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.side-title').click()
    await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
    const sw = p.getByRole('switch', { name: 'Copy conversations to Discord' })
    await p.getByRole('button', { name: 'Change Icon' }).waitFor()
    expect(await sw.count()).toBe(0)
    f.hub.events.send('MACHINE_BOTS_UPDATE', { machine: 'workstation', discord_user_id: '900000000000000077', name: 'Workstation', color: null }, {})
    await sw.waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('Server settings wait for the hub, and report a failed change', async () => {
  const { p, dialog: steps } = await serverSettings('phone')
  const answer = Promise.withResolvers<void>()
  try {
    const writes: boolean[] = []
    await p.route('**/client/discord-copy', async route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { hub: false, channels: {} } })
      writes.push(route.request().postDataJSON().copy)
      await answer.promise
      if (writes.length === 2) return route.fulfill({ status: 403, json: { error: 'Could not change copying' } })
      return route.fulfill({ json: { hub: writes.at(-1), channels: {} } })
    })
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
  } finally { answer.resolve(); await p.context().close() }
}, 60_000)

for (const where of ['server', 'channel'] as const) test.skipIf(!behaviour)(`the setting that could not be read keeps its place and says so, and is read again: ${where}`, async () => {
  const { p, dialog } = where === 'server' ? await serverSettings('phone') : await channelSettings(f.demo.website.id, 'phone')
  let answer: 'lost' | 'older' | 'good' = 'lost'
  try {
    await p.route('**/client/discord-copy', (r) => (answer === 'lost' ? r.abort() : answer === 'older' ? r.fulfill({ status: 404, json: {} }) : r.fallback()))
    await p.reload()
    const open = async () => {
      if (await dialog.isVisible()) return
      if (where === 'server') {
        await p.getByRole('button', { name: 'Channels' }).first().tap()
        await p.locator('.side-title').click()
        await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
      } else {
        await p.locator('.chat-header .chat-title').first().tap()
        await p.getByRole('button', { name: 'More options' }).tap()
        await p.locator('.sheet-item', { hasText: /Edit (Channel|Thread)/ }).click()
      }
      await dialog.waitFor()
      const nav = dialog.getByRole('button', { name: 'Overview', exact: true })
      if (await nav.isVisible().catch(() => false)) await nav.click()
    }
    await p.locator('.chat-header').waitFor()
    await open()
    await dialog.getByText("Couldn't load this setting.").waitFor()
    expect(await dialog.getByText('Copy conversations to Discord').count()).toBe(1)
    expect(await dialog.getByRole(where === 'server' ? 'switch' : 'radio', { name: /Copy conversations|^On$/ }).count()).toBe(0)
    answer = 'good'
    await dialog.getByRole('button', { name: 'Retry' }).click()
    await (where === 'server' ? dialog.getByRole('switch', { name: 'Copy conversations to Discord' }) : radio(dialog, 'On')).first().waitFor()
    expect(await dialog.locator('.not-loaded').count()).toBe(0)
    // One that knows no such setting has nothing to say of it.
    answer = 'older'
    await p.reload()
    await p.locator('.chat-header').waitFor()
    const read = p.waitForResponse('**/client/discord-copy')
    await open()
    await read
    await expect.poll(() => dialog.innerText()).not.toContain('Copy conversations to Discord')
    expect(await dialog.locator('.not-loaded').count()).toBe(0)
  } finally { await p.close() }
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

test.skipIf(!behaviour)('a delayed read cannot undo a newer change', async () => {
  const p = await f.page('desktop')
  const release = Promise.withResolvers<void>(), started = Promise.withResolvers<void>()
  let first = true
  try {
    await p.route('**/client/discord-copy', async route => {
      if (first) {
        first = false
        started.resolve()
        await release.promise
      }
      await route.fulfill({ json: { hub: route.request().method() === 'GET', channels: {} } })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    const settings = p.getByRole('dialog', { name: 'Server settings' })
    const open = async () => {
      await p.locator('.side-title').click()
      await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
      await settings.waitFor()
    }
    await open()
    await started.promise
    await p.keyboard.press('Escape')
    await settings.waitFor({ state: 'detached' })
    await open()
    const sw = settings.getByRole('switch', { name: 'Copy conversations to Discord' })
    await sw.click()
    await expect.poll(() => sw.isChecked()).toBe(false)
    const reply = p.waitForResponse('**/client/discord-copy')
    release.resolve()
    await (await reply).finished()
    await sw.click({ trial: true })
    expect(await sw.isChecked()).toBe(false)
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
  expect(await dialog.getByText('On, Discord also stores every message here, pasted passwords included.').count()).toBe(1)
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
  await dialog.getByRole('button', { name: 'Change Icon' }).waitFor()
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
