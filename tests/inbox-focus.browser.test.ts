import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await f.demo.kimaki.send('Original conversation')
  await f.demo.website.send(`<@${f.owner}> Other notice`)
}, 25_000)
afterAll(async () => { await f?.stop() })

const cases = ['delete', 'dismiss', 'access', 'for you', 'move', 'escape', 'back', 'list back']
for (const action of cases) test.skipIf(!ready)(`Inbox focus after ${action}`, async () => {
  const phone = action.endsWith('back')
  const revoke = phone || action === 'access'
  const thread = await f.demo.website.threads.create({ name: `Reports ${action}` })
  const text = `Report for ${action}`
  const note = await thread.send(`<@${f.owner}> ${text}`)
  const p = await f.page(phone ? 'phone' : 'desktop', { mentionsDensity: 'all' }, phone ? { ios: true } : { windows: true })
  const gate = Promise.withResolvers<void>()
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    const origin = `#/c/${f.demo.kimaki.id}`
    await f.go(p, origin)
    const box = p.locator('.composer textarea').first()
    const draft = 'Work in progress'
    await box.fill(draft)
    await box.blur()
    let sends = 0
    p.on('request', req => {
      if (req.method() === 'POST' && new URL(req.url()).pathname.endsWith('/messages')) sends++
    })
    if (action === 'list back') {
      await p.locator('.chat-header .menu').first().tap()
      await p.locator('.sidebar.open').waitFor()
      await p.locator('.inbox-button').first().tap()
    } else if (phone) await p.keyboard.press('Control+i')
    else await p.locator('.inbox-button:visible').first().click()
    const panel = p.locator('.inbox-panel')
    const tab = panel.getByRole('tab', { name: /^Mentions/ })
    // A phone's Inbox has no tabs (as Discord's Notifications): the mention is a row of its one page.
    if (action !== 'for you' && !phone) await tab.click({ timeout: 3000 })
    const row = panel.locator(phone ? '.notif-open' : '.cm-main', { hasText: text }).first()
    await row.waitFor({ timeout: 3000 })
    const key = phone ? row : action === 'dismiss' ? row.getByLabel('Dismiss') : row.locator('.cm-jump')
    await key.focus({ timeout: 2000 })
    expect(await key.evaluate(el => el === document.activeElement)).toBe(true)
    const other = panel.getByRole('tab', { name: /^Unreads/ })
    if (action === 'move') await other.focus()
    if (revoke) {
      const view = f.hub.access.view.bind(f.hub.access)
      vi.spyOn(f.hub.access, 'view').mockImplementation(async user => {
        const before = await view(user)
        if (user !== f.owner) return before
        const channels = new Map(before.channels), listed = new Map(before.listed)
        channels.delete(thread.id)
        listed.delete(thread.id)
        return { ...before, channels, listed }
      })
      let held = false
      await p.route('**/client/inbox', async route => {
        held = true
        await gate.promise
        await route.fallback()
      })
      const guildId = thread.guildId
      f.hub.events.send('ACCESS_CHANGED', { guild_id: guildId }, { guildId })
      await expect.poll(() => held).toBe(true)
    } else if (action === 'dismiss') await p.keyboard.press('Enter')
    else await note.delete()
    await row.waitFor({ state: 'detached', timeout: 2500 })
    const focus = () => p.evaluate(() => [document.activeElement?.tagName, !!document.activeElement?.closest('.inbox-panel')])
    const after = await focus()
    if (action === 'move') {
      expect(await other.evaluate(el => el === document.activeElement)).toBe(true)
      expect(await box.inputValue()).toBe(draft)
      return
    }
    if (phone) await panel.locator('.panel-back').first().tap({ timeout: 2200 })
    else if (action === 'escape') await p.keyboard.press('Escape')
    else {
      await p.keyboard.press('Enter')
      expect(sends).toBe(0)
      expect(await box.inputValue()).toBe(draft)
      expect(new URL(p.url()).hash === origin).toBe(true)
      await p.keyboard.type('x')
      await p.keyboard.press('Enter')
    }
    const keys = await focus()
    if (revoke) {
      const reply = !phone && p.waitForResponse('**/client/inbox')
      gate.resolve()
      await reply
    }
    await p.waitForTimeout(250)
    expect.soft(sends).toBe(0)
    expect.soft(await box.inputValue()).toBe(draft)
    expect(await row.count()).toBe(0)
    if (phone || action === 'escape') {
      expect(await panel.count()).toBe(0)
      expect(await p.locator('.sidebar.open').count()).toBe(action === 'list back' ? 1 : 0)
    } else {
      expect(after[1]).toBe(true)
      expect(keys[1]).toBe(true)
      expect((await focus())[1]).toBe(true)
      expect(await panel.count()).toBe(1)
    }
    if (action !== 'list back') expect(new URL(p.url()).hash === origin).toBe(true)
  } finally { gate.resolve(); vi.restoreAllMocks(); await p.context().close() }
}, 20_000)

test.skipIf(!ready)('a chat whose mentions are read offers no tick to press, and the keyboard stays in the Inbox', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await f.demo.website.send(`<@${f.owner}> a fresh one`)
    await p.locator('.inbox-button:visible').first().click()
    const panel = p.locator('.inbox-panel')
    await panel.getByRole('tab', { name: 'Mentions' }).click()
    const tick = panel.locator('.inbox-card', { hasText: 'a fresh one' }).getByRole('button', { name: 'Mark read' })
    await expect.poll(() => tick.isEnabled()).toBe(true)
    await tick.focus()
    await p.keyboard.press('Enter')
    await expect.poll(() => tick.isDisabled()).toBe(true)
    await panel.getByText('a fresh one').waitFor()
    await p.keyboard.press('Escape')
    await panel.waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 60_000)
