import { expect, test } from 'vitest'
import { ready, startFold } from './fold-kit.ts'

test.skipIf(!ready)('Undo after a slow mention dismissal survives a fresh Inbox read', async () => {
  const f = await startFold()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  try {
    const note = await f.demo.website.send(`<@${f.owner}> Check the trays`)
    const p = await f.page('desktop', { mentionsDensity: 'all' })
    let paused = false, restored = false
    await p.route('**/client/mentions/dismiss', async r => {
      paused = true
      await held
      await r.continue()
    })
    p.on('request', r => { if (r.url().endsWith('/client/mentions/restore')) restored = true })
    await f.go(p, '#/inbox')
    const row = p.locator('.mentions-page .cm-row', { hasText: 'Check the trays' })
    await row.hover()
    await row.getByRole('button', { name: 'Dismiss', exact: true }).click()
    await expect.poll(() => paused).toBe(true)
    const dismissed = p.waitForResponse('**/client/mentions/dismiss')
    const done = p.waitForResponse('**/client/mentions/restore')
    await p.locator('.cm-toast').getByRole('button', { name: 'Undo' }).click()
    await row.waitFor()
    expect.soft(restored).toBe(false)
    release()
    await Promise.all([dismissed, done])
    const ids = await p.evaluate(async () => {
      const response = await fetch('/client/inbox')
      const { mentions } = await response.json() as { mentions: { message: { id: string } }[] }
      return mentions.map(m => m.message.id)
    })
    expect(ids).toContain(note.id)
    await row.waitFor()
  } finally { release(); await f.stop() }
}, 30_000)

test.skipIf(!ready)('a late Mentions response cannot reinsert a thread after access changes', async () => {
  const f = await startFold()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  try {
    const thread = await f.demo.website.threads.create({ name: 'Tray report' })
    await thread.send(`<@${f.owner}> Earlier report`)
    await f.demo.website.send(`<@${f.owner}> Still visible`)
    const p = await f.page('desktop')
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    let paused = false
    await p.route('**/client/inbox', async r => {
      const response = await r.fetch()
      paused = true
      await held
      await r.fulfill({ response })
    }, { times: 1 })
    await p.keyboard.press('Control+i')
    await p.getByRole('tab', { name: /^Mentions/ }).click()
    await expect.poll(() => paused).toBe(true)
    await thread.delete()
    await f.hub.events.flush()
    const arriving = p.waitForResponse('**/client/inbox')
    release()
    await arriving
    const body = p.locator('.inbox-panel .panel-body')
    await body.getByText(/Still visible/).first().waitFor()
    expect(await body.innerText()).not.toContain('Earlier report')
  } finally { release(); await f.stop() }
}, 30_000)

test.skipIf(!ready)('reopening phone Mentions keeps the jumped row in place after a new card arrives', async () => {
  const f = await startFold()
  try {
    for (let n = 1; n <= 15; n++) {
      const thread = await f.demo.website.threads.create({ name: `Tray ${n}` })
      await thread.send(`<@${f.owner}> Sample ${n} ready`)
    }
    const p = await f.page('phone', {}, { ios: true })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const mentions = p.getByRole('tab', { name: /^Mentions/ })
    const inbox = async () => {
      await p.keyboard.press('Control+i')
      await mentions.tap()
    }
    const row = p.locator('.inbox-panel .cm-main', { hasText: 'Sample 6 ready' })
    const y = () => row.evaluate(el => el.getBoundingClientRect().top - el.closest('.panel-body')!.getBoundingClientRect().top)
    await inbox()
    await row.evaluate(el => el.scrollIntoView({ block: 'center' }))
    const before = await y()
    await row.tap()
    await p.locator('.chat-history .highlight').waitFor()
    await p.goBack()
    await f.demo.website.send(`<@${f.owner}> A new card above the reader`)
    // Reopened within minutes, the Inbox comes back on Mentions by itself (tab-memory.ts), so the
    // reader does not tap the tab again: a tap would rightly take focus to the tab.
    await p.keyboard.press('Control+i')
    await expect.poll(() => mentions.getAttribute('aria-selected')).toBe('true')
    await row.waitFor()
    await expect.poll(y).toBeCloseTo(before, 0)
    expect(await row.evaluate(el => el === document.activeElement)).toBe(true)
  } finally { await f.stop() }
}, 40_000)

test.skipIf(!ready)('a server with a pending directory must not suggest a removed member', async () => {
  const f = await startFold()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  try {
    const p = await f.page('desktop')
    await f.go(p, `#/c/${f.demo.website.id}`)
    const guildId = f.demo.website.guildId
    const user = { id: '774001', username: 'tansy', global_name: 'Tansy Guest', bot: false }
    const member = (event: string) => f.hub.events.send(event, { guild_id: guildId, user }, { guildId })
    member('GUILD_MEMBER_ADD')
    await p.locator('.chat-header .search-field').click()
    await p.locator('.search-page-field input').fill('from:tan')
    const match = p.locator('.search-suggest b', { hasText: user.global_name })
    await match.waitFor()
    let paused = false
    await p.route('**/client/state*', async r => {
      const response = await r.fetch()
      paused = true
      await held
      await r.fulfill({ response })
    }, { times: 1 })
    member('GUILD_MEMBER_REMOVE')
    f.hub.events.send('ACCESS_CHANGED', { guild_id: guildId }, { guildId })
    await expect.poll(() => paused).toBe(true)
    expect.soft(await match.count()).toBe(0)
    const refreshed = p.waitForResponse('**/client/state*')
    release()
    await refreshed
    await match.waitFor({ state: 'detached' })
  } finally { release(); await f.stop() }
}, 30_000)
