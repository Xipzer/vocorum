import { afterAll, beforeAll, expect, test } from 'vitest'
import path from 'node:path'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { wholeState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })
const draft = 'Keep writing\n  on the next line'
const evidence = process.env['ACTION_PAIRS']

async function setup(theme: string) {
  const thread = await f.demo.kimaki.threads.create({ name: 'Message review' })
  const other = await thread.send('Original words')
  const p = await f.page('phone', { theme }, { ios: true, touch: true })
  await p.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text } } }))
  await f.go(p, `#/c/${thread.id}`)
  const mine = await p.evaluate(async id => (await (await fetch(`/client/channels/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'My original message' }) })).json()).id as string, thread.id)
  const box = p.locator('.composer textarea').first()
  const row = (id: string) => p.locator(`#m-${id}`)
  await row(mine).waitFor()
  await box.fill(draft); await box.blur()
  const writes: string[] = [], replies: string[] = []
  p.on('request', req => {
    const uri = new URL(req.url()).pathname
    if (req.method() === 'GET' || !uri.startsWith('/client/')) return
    if (uri.endsWith('/messages') && req.method() === 'POST') replies.push(req.postDataJSON().message_reference?.message_id)
    if (/\/(messages|pins|bookmarks|schedules)(\/|$)/.test(uri)) writes.push(`${req.method()} ${uri}`)
  })
  const layer = p.locator('.sheet-layer'), button = (name: string) => layer.locator('.sheet-item, .sheet-answer').filter({ hasText: new RegExp(`^${name}$`) })
  const menu = async (id = other.id) => {
    await layer.waitFor({ state: 'detached' })
    await row(id).locator('.markdown').first().click({ button: 'right', position: { x: 9, y: 9 } })
    await button('Reply').waitFor()
  }
  const choose = async (name: string) => {
    const action = button(name)
    await action.scrollIntoViewIfNeeded()
    await action.tap()
  }
  const escape = async () => {
    if (await layer.count()) { await p.keyboard.press('Escape'); await layer.waitFor({ state: 'detached' }) }
  }
  const shot = async (name: string) => {
    if (evidence) await p.screenshot({ path: path.join(evidence, `${theme}-${name}.png`) })
  }
  const settle = () => p.evaluate(async () => {
    await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    await Promise.allSettled(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished))
  })
  return { p, thread, mine, other, row, box, writes, replies, layer, button, menu, choose, escape, shot, settle }
}

for (const theme of evidence ? ['vocorum', 'dark'] : ['vocorum']) {
  test.skipIf(!behaviour)(`confirmed actions happen once and preserve the original timestamp and draft (${theme})`, async () => {
    const { p, mine, thread, row, menu, choose, button, layer, writes, box } = await setup(theme)
    try {
      const uri = `/client/channels/${thread.id}`
      const stamp = () => row(mine).locator('.message-time').first().getAttribute('title')
      const before = await stamp()
      expect(before).toBeTruthy()
      await menu(mine); await choose('Edit Message')
      const edit = p.locator('.composer[data-edit] textarea')
      await edit.fill('Corrected words'); await edit.press('Enter')
      await edit.waitFor({ state: 'detached' })
      await row(mine).getByText('Corrected words').first().waitFor()
      expect(await stamp()).toBe(before)
      await menu(mine); await choose('Pin Message')
      await button('Pin').evaluate(el => { (el as HTMLElement).click(); (el as HTMLElement).click() })
      await layer.waitFor({ state: 'detached' })
      await expect.poll(() => writes).toEqual([`PATCH ${uri}/messages/${mine}`, `PUT ${uri}/pins/${mine}`])
      await menu(mine); await choose('Unpin Message')
      await expect.poll(() => writes.length).toBe(3)
      await menu(mine); await choose('Create Reminder')
      const option = layer.locator('.sheet-item').first()
      await option.waitFor(); await option.tap()
      await expect.poll(() => writes.length).toBe(4)
      await menu(mine); await choose('Delete Message')
      await button('Delete').evaluate(el => { (el as HTMLElement).click(); (el as HTMLElement).click() })
      await row(mine).waitFor({ state: 'detached' })
      expect(writes).toEqual([`PATCH ${uri}/messages/${mine}`, `PUT ${uri}/pins/${mine}`, `DELETE ${uri}/pins/${mine}`, 'POST /client/schedules', `DELETE ${uri}/messages/${mine}`])
      expect(await box.inputValue()).toBe(draft)
    } finally { await p.context().close() }
  }, 40_000)

  test.skipIf(!behaviour)(`an edited target retires a delete confirmation; a removed row cannot become a reply (${theme})`, async () => {
    const { p, other, button, choose, row, box, menu, escape, layer, writes, shot, settle } = await setup(theme)
    try {
      await menu()
      await choose('Delete Message')
      await button('Delete').waitFor()
      await other.edit('New text that was not confirmed')
      await row(other.id).getByText('New text that was not confirmed', { exact: false }).first().waitFor()
      await settle(); await shot('changed-confirmation')
      expect.soft(await layer.count()).toBe(0)
      await escape()
      await menu()
      await other.delete()
      await row(other.id).waitFor({ state: 'detached' })
      await settle(); await shot('removed-target')
      expect.soft(await layer.count()).toBe(0)
      if (await button('Reply').count()) await choose('Reply')
      await settle()
      expect.soft(await p.locator('.reply-ping').count()).toBe(0)
      expect(await box.inputValue()).toBe(draft)
      expect(writes).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`a permission refresh retires an open message sheet and any reaction picker (${theme})`, async () => {
    const { p, thread, mine, menu, button, escape, box, writes, layer, shot, settle } = await setup(theme)
    try {
      // Refresh the client with a synthetic restricted view. No guild or
      // account permissions are changed, even in the disposable hub.
      await p.route(url => url.pathname === '/client/state', async r => {
        const state = await (await wholeState(r)).json()
        for (const c of state.threads) if (c.id === thread.id) c.permissions = String((1n << 38n) | 3072n | 64n)
        await r.fulfill({ json: state })
      })
      const refresh = async () => {
        const refreshed = p.waitForResponse(r => new URL(r.url()).pathname === '/client/state')
        f.hub.events.send('ACCESS_CHANGED', { guild_id: thread.guildId }); await f.hub.events.flush()
        await refreshed; await settle()
      }
      await menu(); expect(await button('Delete Message').count()).toBe(1)
      await refresh()
      expect(await layer.count()).toBe(0)
      await menu()
      expect(await button('Delete Message').count()).toBe(0)
      expect(await button('Pin Message').count()).toBe(0)
      await escape(); await menu(mine)
      expect(await button('Edit Message').count()).toBe(1)
      expect(await button('Delete Message').count()).toBe(1)
      await p.locator('.sheet-quick.add').tap()
      const picker = p.locator('.emoji-picker')
      await picker.waitFor()
      await refresh(); await shot('access-picker')
      expect.soft(await picker.count()).toBe(0)
      expect(await box.inputValue()).toBe(draft)
      expect(writes).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`actions distinguish author, cancel safely, bookmark once and reply to the selected row (${theme})`, async () => {
    const { p, thread, mine, other, row, menu, button, choose, escape, box, writes, replies, layer, shot } = await setup(theme)
    try {
      await menu(mine); await shot('mine')
      expect(await button('Edit Message').count()).toBe(1)
      await choose('Edit Message')
      const edit = p.locator('.composer[data-edit] textarea')
      await edit.fill('Unsent edit'); await edit.press('Escape')
      await edit.waitFor({ state: 'detached' })
      expect(await row(mine).textContent()).toContain('My original message')
      await menu(); await shot('other')
      expect(await button('Edit Message').count()).toBe(0)
      await choose('Delete Message'); await button('Delete').waitFor(); await escape()
      await menu(); await choose('Pin Message'); await button('Pin').waitFor(); await escape()
      await layer.waitFor({ state: 'detached' })
      expect(writes).toEqual([])
      await menu(); await choose('Copy Text')
      await expect.poll(() => p.evaluate(() => document.documentElement.dataset.copied)).toBe('Original words')
      await menu(); await choose('Copy Message Link')
      await expect.poll(() => p.evaluate(() => document.documentElement.dataset.copied)).toBe(`${f.origin}/#/c/${thread.id}/${other.id}`)
      await menu(); await choose('Bookmark Message')
      const target = `/client/bookmarks/${thread.id}/${other.id}`
      await expect.poll(() => writes).toEqual([`PUT ${target}`])
      await menu(); await choose('Remove Bookmark')
      await expect.poll(() => writes).toEqual([`PUT ${target}`, `DELETE ${target}`])
      expect(await box.inputValue()).toBe(draft)
      await menu(); await choose('Reply')
      await p.locator('.reply-ping').waitFor()
      await thread.send('Something arrived later')
      await p.getByText('Something arrived later').first().waitFor()
      await p.locator('.composer button.send').first().tap()
      await expect.poll(() => replies).toEqual([other.id])
      await expect.poll(() => box.inputValue()).toBe('')
      expect(writes).toEqual([`PUT ${target}`, `DELETE ${target}`, `POST /client/channels/${thread.id}/messages`])
    } finally { await p.context().close() }
  }, 45_000)
}
