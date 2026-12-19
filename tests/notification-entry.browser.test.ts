import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const first = await f.demo.website.send('Garden notes')
  await first.reply(`<@${f.owner}> Spring planting`)
  await f.hub.events.flush()
}, 40_000)
afterAll(async () => { await f?.stop() })

async function open(withIndirect = false) {
  const p = await f.page('phone', { theme: 'dark' }, { ios: true })
  if (withIndirect) await p.route('**/client/inbox', async route => {
    // Whether a bot can ping everybody is independent of the presentation filter.
    const response = await route.fetch()
    const json = await response.json()
    const item = json.mentions[0]
    json.mentions.push({ ...item, message: { ...item.message, id: '4512', content: '@everyone Garden meeting',
      mentions: [], mention_everyone: true, message_reference: null, referenced_message: null } })
    await route.fulfill({ response, json })
  })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-header .menu').first().tap()
  await p.locator('.inbox-button:visible').first().tap()
  const panel = p.locator('.inbox-panel')
  // A phone's Inbox is Discord's Notifications page (19 Dec): each mention a row, tapped or held.
  const row = panel.locator('.notif-open', { hasText: 'Spring planting' }).first()
  await row.waitFor({ timeout: 2500 })
  return { p, panel, row }
}

test.skipIf(!behaviour)('a loaded phone Inbox has a More menu for notification filters and shortcuts', async () => {
  const { p, panel } = await open()
  try {
    const more = panel.getByRole('button', { name: 'More', exact: true })
    expect(await more.count()).toBe(1)
    await more.tap()
    const actions = p.locator('.sheet-layer')
    await actions.waitFor({ timeout: 1500 })
    for (const label of ['Show Role Mentions', 'Show Indirect Mentions', 'Bookmarks', 'Reminders', 'Scheduled Messages', 'Notification Settings']) {
      expect(await actions.locator('.sheet-item', { hasText: label }).count(), label).toBe(1)
    }
    await p.keyboard.press('Escape')
    await actions.waitFor({ state: 'hidden' })
    expect(await panel.isVisible()).toBe(true)
    for (const name of ['Bookmarks', 'Reminders']) {
      await more.tap()
      await actions.getByText(name, { exact: true }).tap()
      await panel.getByText(`No ${name.toLowerCase()}`, { exact: true }).waitFor({ timeout: 2000 })
      // No tabs on a phone's page: its own Back returns to Notifications.
      await panel.locator('.panel-back').first().tap()
      await panel.locator('.panel-title', { hasText: 'Notifications' }).waitFor({ timeout: 2000 })
    }
    await more.tap()
    await actions.getByText('Notification Settings', { exact: true }).tap()
    await p.locator('.settings-layer').getByText('Push notifications', { exact: true }).first().waitFor({ timeout: 2500 })
  } finally { await p.context().close() }
}, 15_000)

test.skipIf(!behaviour)('indirect notification filter leaves explicit replies and the schedule shortcut available', async () => {
  const { p, panel, row } = await open(true)
  try {
    const indirect = panel.locator('.notif-open', { hasText: 'Garden meeting' })
    expect(await indirect.count()).toBe(1)
    const more = panel.getByRole('button', { name: 'More', exact: true })
    const actions = p.locator('.sheet-layer')
    await more.tap()
    const toggle = actions.getByRole('menuitemcheckbox', { name: /Show Indirect Mentions/ })
    expect(await toggle.getAttribute('aria-checked')).toBe('true')
    await toggle.tap()
    await indirect.waitFor({ state: 'hidden', timeout: 2000 })
    expect(await row.isVisible()).toBe(true)
    if (!await actions.isVisible()) await more.tap()
    expect(await toggle.getAttribute('aria-checked')).toBe('false')
    await actions.getByText('Scheduled Messages', { exact: true }).tap()
    await p.locator('.scheduled-list').waitFor({ timeout: 2500 })
  } finally { await p.context().close() }
}, 15_000)

test.skipIf(!behaviour)('holding a phone notification opens its removal action and release does not jump', async () => {
  const { p, panel, row } = await open()
  try {
    const url = p.url()
    const rect = (await row.boundingBox())!
    const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    const cdp = engine === 'chromium' && await p.context().newCDPSession(p)
    const pointer = { pointerType: 'touch', pointerId: 19, isPrimary: true, clientX: point.x, clientY: point.y }
    if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    else await row.dispatchEvent('pointerdown', pointer)
    await p.waitForTimeout(800)
    const layer = p.locator('.sheet-layer')
    const during = await layer.count()
    if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    else await row.dispatchEvent('pointerup', pointer)
    await p.waitForTimeout(180)
    expect(during).toBe(1)
    expect(await panel.isVisible()).toBe(true)
    expect(await layer.getByText(/^(Dismiss|Remove Notification)$/).count()).toBe(1)
    expect(p.url()).toBe(url)
    await p.keyboard.press('Escape')
    await layer.waitFor({ state: 'hidden' })
    expect(await row.isVisible()).toBe(true)
    await row.tap()
    await expect.poll(() => new URL(p.url()).hash).toBe(`#/c/${f.demo.website.id}`)
  } finally { await p.context().close() }
}, 15_000)
