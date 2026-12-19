import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
let hidden = new Set<string>()
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await f.demo.kimaki.send('Original conversation')
  await f.demo.website.send('Website notes')
  // Withdraw only the routes a case names from the disposable viewer.
  const view = f.hub.access.view.bind(f.hub.access)
  vi.spyOn(f.hub.access, 'view').mockImplementation(async user => {
    const before = await view(user)
    if (user !== f.owner || !hidden.size) return before
    const channels = new Map(before.channels), listed = new Map(before.listed)
    for (const id of hidden) { channels.delete(id); listed.delete(id) }
    return { ...before, channels, listed }
  })
}, 25_000)
afterAll(async () => { vi.restoreAllMocks(); await f?.stop() })

async function access(p: Page, id: string, visible: boolean) {
  if (visible) hidden.delete(id)
  else hidden.add(id)
  const reply = p.waitForResponse(r => new URL(r.url()).pathname === '/client/state')
  const guildId = f.demo.website.guildId
  f.hub.events.send('ACCESS_CHANGED', { guild_id: guildId }, { guildId })
  await reply
  await p.waitForTimeout(250)
}

const where = (p: Page) => p.evaluate(() => ({
  hash: location.hash,
  list: Boolean(document.querySelector('.sidebar.open')),
  unavailable: Boolean(document.querySelector('.app > .chat.no-channel')),
}))

const cases = ['panel current', 'panel middle', 'panel restored', 'browser current', 'browser middle', 'browser restored', 'phone browser middle', 'browser two middle', 'browser forward middle', 'browser link withdrawn', 'inbox', 'split']
for (const name of cases) test.skipIf(!ready)(`Back after access change: ${name}`, async () => {
  const phone = name.startsWith('phone') || (!name.startsWith('browser') && name !== 'split')
  const p = await f.page(phone ? 'phone' : 'desktop', { mentionsDensity: 'all' }, phone ? { ios: true } : { windows: true })
  const thread = await (await f.demo.website.send(`Start ${name}`)).startThread({ name: `Middle ${name}` })
  const note = await thread.send(`<@${f.owner}> Middle note ${name}`)
  hidden = new Set()
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    const original = f.demo.kimaki.id, later = f.demo.website.id
    await f.go(p, `#/c/${original}`)
    const box = p.locator('.app > .chat .composer textarea').first()
    await box.fill('Original draft')
    await box.blur()
    const link = async (id: string) => {
      await p.evaluate(id => { location.hash = `#/c/${id}` }, id)
      await p.waitForFunction(id => location.hash === `#/c/${id}` && !document.querySelector('.sidebar.open'), id)
      await p.waitForTimeout(450)
    }
    if (name === 'inbox') {
      await p.keyboard.press('Control+i')
      const panel = p.locator('.inbox-panel')
      // A phone's Inbox has no tabs (Discord Notifications, 19 Dec): the mention is a row of its one page.
      await panel.locator('.notif-open', { hasText: `Middle note ${name}` }).first().click()
      await p.waitForFunction(id => location.hash === `#/c/${id}`, thread.id)
      await p.locator(`#m-${note.id}`).waitFor()
      await p.waitForTimeout(450)
    } else if (name === 'split') {
      await link(later)
      await p.locator('.thread-card', { hasText: `Middle ${name}` }).first().click()
      await p.locator('.split-panel .composer textarea').first().fill('Split draft')
    } else await link(thread.id)
    const second = name.includes('two') ? await (await f.demo.website.send('Second start')).startThread({ name: 'Second middle' }) : null
    if (second) await link(second.id)
    if (name.endsWith('middle') || name.endsWith('restored')) await link(later)
    if (name.endsWith('withdrawn')) await link(original)
    await access(p, thread.id, false)
    if (second) await access(p, second.id, false)
    if (name.endsWith('restored')) await access(p, thread.id, true)
    const before = await where(p)
    if (name.endsWith('withdrawn')) {
      // An explicit link is honoured and explains itself; only traversal steps over it.
      await p.evaluate(id => { location.hash = `#/c/${id}` }, thread.id)
      await p.waitForTimeout(500)
      const shown = await where(p)
      expect(shown.hash).toBe(`#/c/${thread.id}`)
      expect(shown.unavailable).toBe(true)
      await p.goBack()
    } else if (name.includes('forward')) {
      await p.goBack()
      await p.waitForTimeout(500)
      expect((await where(p)).hash).toBe(`#/c/${original}`)
      await p.goForward()
      await p.waitForTimeout(700)
      const ahead = await where(p)
      expect(ahead.hash).toBe(`#/c/${later}`)
      expect(ahead.unavailable).toBe(false)
      await p.goBack()
    } else if (name.includes('browser') || name === 'split') await p.goBack()
    else await p.locator('.app > .chat .menu').first().tap()
    await p.waitForTimeout(700)
    const after = await where(p)
    const draft = await box.count() ? await box.inputValue() : null
    console.log('measure', engine, name, JSON.stringify(before), JSON.stringify(after), draft)
    expect.soft(after.unavailable).toBe(false)
    if (!name.endsWith('restored')) expect.soft(after.hash.includes(thread.id) || Boolean(second && after.hash.includes(second.id))).toBe(false)
    if (name === 'split') {
      expect.soft(await p.locator('.split-panel').count()).toBe(0)
      expect.soft(after.hash).toBe(`#/c/${original}`)
    } else {
      if (!name.endsWith('restored')) expect.soft(after.hash).toBe(`#/c/${original}`)
      expect.soft(after.list).toBe(false)
    }
    if (after.hash === `#/c/${original}`) expect.soft(draft).toBe('Original draft')
  } finally { await p.context().close() }
}, 25_000)
