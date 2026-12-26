import { expect, test } from 'vitest'
import { ready, startFold } from './fold-kit.ts'

for (const remove of [false, true]) {
  test.skipIf(!ready)(`phone Search returns to the same server, words and second-page place (removed: ${remove})`, async () => {
    const f = await startFold()
    try {
      const c = f.demo.website, notes = []
      for (let i = 0; i < 38; i++) notes.push(await c.send(`Marigold note ${i}`))
      await f.hub.search.flush()
      const p = await f.page('phone', { theme: remove ? 'dark' : 'vocorum' }, { ios: true })
      const origin = `#/c/${f.demo.kimaki.id}`
      await f.go(p, origin)
      const offsets: number[] = [], scopes: (string | null)[] = []
      p.on('request', request => {
        const u = new URL(request.url())
        if (u.pathname !== '/client/search' || !u.searchParams.get('q')?.includes('Marigold')) return
        offsets.push(Number(u.searchParams.get('offset')))
        scopes.push(u.searchParams.get('guild_id'))
      })
      const q = '  Marigold   in:website  '
      const field = p.locator('.search-page-field input'), body = p.locator('.search-body')
      const rows = body.locator('[data-result]'), hit = body.locator(`[data-result="${notes[8]!.id}"]`)
      await p.keyboard.press('Control+f')
      await p.getByLabel('Search the whole server').click()
      await field.fill(q)
      await rows.last().evaluate(el => el.scrollIntoView())
      await expect.poll(() => rows.count()).toBe(38)
      await hit.focus()
      await hit.evaluate(el => el.scrollIntoView({ block: 'center' }))
      const top = () => body.evaluate(el => el.scrollTop)
      const y = () => hit.evaluate(el => el.getBoundingClientRect().top - el.closest('.search-body')!.getBoundingClientRect().top)
      const before = await top(), at = await y()
      await hit.press('Enter')
      await p.locator(`#m-${notes[8]!.id}.highlight`).waitFor()
      if (remove) await notes[8]!.delete()
      else {
        await notes[8]!.edit('Marigold revised')
        await c.send('Marigold newest')
      }
      await f.hub.search.flush()
      await p.goBack()
      await expect.poll(() => new URL(p.url()).hash).toBe(origin)
      // Back brings Search back over the chat it lands on: the address changes first, its chat as
      // Back's slide ends (WebKit lands it later than Chromium).
      await expect.poll(() => p.locator('.chat-header .chat-title').first().innerText()).toContain(f.demo.kimaki.name)
      await field.waitFor()
      expect(await field.inputValue()).toBe(q)
      await expect.poll(() => rows.count()).toBe(remove ? 37 : 39)
      expect(await hit.count()).toBe(remove ? 0 : 1)
      expect(await (remove ? field : hit).evaluate(el => el === document.activeElement)).toBe(true)
      if (remove) {
        expect(await top()).toBeCloseTo(before, 0)
        await p.keyboard.press('Enter')
        expect(new URL(p.url()).hash).toBe(origin)
      } else {
        expect(await y()).toBeCloseTo(at, 0)
        expect(await hit.innerText()).toContain('revised')
      }
      expect(offsets).toEqual([0, 25, 0, 25])
      expect(scopes).toEqual(Array(4).fill(c.guildId))
    } finally { await f.stop() }
  }, 35_000)
}

test.skipIf(!ready)('losing the last numbered hit falls back once without choosing a different row', async () => {
  const f = await startFold()
  try {
    const c = f.demo.website, last = await c.send('Allium oldest')
    for (let i = 0; i < 25; i++) await c.send(`Allium newer ${i}`)
    await f.hub.search.flush()
    const p = await f.page('desktop')
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const offsets: number[] = []
    p.on('request', request => {
      const u = new URL(request.url())
      if (u.pathname === '/client/search' && u.searchParams.get('q') === 'Allium') offsets.push(Number(u.searchParams.get('offset')))
    })
    await p.keyboard.press('Control+Shift+F')
    const field = p.locator('.search-page-field input')
    await field.fill('Allium')
    await p.locator('.search-pages').getByRole('button', { name: 'Next' }).click()
    const hit = p.locator(`[data-result="${last.id}"]`)
    await hit.focus()
    await last.delete()
    await f.hub.search.flush()
    await hit.waitFor({ state: 'detached' })
    await expect.poll(() => p.locator('.search-panel [data-result]').count(), { timeout: 3000 }).toBe(25)
    expect(await field.evaluate(el => el === document.activeElement)).toBe(true)
    expect(offsets).toEqual([0, 25, 0])
  } finally { await f.stop() }
}, 30_000)

test.skipIf(!ready)('an edit invalidates the original hit during a cold jump', async () => {
  const f = await startFold()
  const hold = Promise.withResolvers<void>()
  try {
    const c = f.demo.website, m = await c.send('Bellflower old'), other = await c.send('Bellflower other')
    await f.hub.search.flush()
    const p = await f.page('phone', {}, { ios: true })
    const origin = `#/c/${f.demo.kimaki.id}`
    await f.go(p, origin)
    let paused = false
    // The chat's newest page is held; the stretch round the message is asked for beside it.
    const newest = (url: URL) => url.pathname.endsWith(`/channels/${c.id}/messages`) && !url.searchParams.has('before') && !url.searchParams.has('after')
    await p.route(newest, async route => {
      const reply = await route.fetch()
      paused = true
      await hold.promise
      await route.fulfill({ response: reply })
    }, { times: 1 })
    await p.keyboard.press('Control+Shift+F')
    const field = p.locator('.search-page-field input')
    await field.fill('Bellflower')
    const row = p.locator(`[data-result="${m.id}"]`)
    await row.press('Enter')
    await expect.poll(() => paused).toBe(true)
    await m.edit('Gone from the results')
    await f.hub.events.flush()
    await f.hub.search.flush()
    const arrived = p.waitForResponse(r => newest(new URL(r.url())))
    hold.resolve()
    await arrived
    await p.waitForTimeout(350)
    expect(new URL(p.url()).hash).toBe(origin)
    expect(await row.count()).toBe(0)
    expect(await p.locator(`[data-result="${other.id}"]`).count()).toBe(1)
    expect(await field.inputValue()).toBe('Bellflower')
    expect(await field.evaluate(el => el === document.activeElement)).toBe(true)
  } finally { hold.resolve(); await f.stop() }
}, 30_000)

test.skipIf(!ready)('a missing mention restores the viewport without focusing the replacement', async () => {
  const f = await startFold()
  try {
    const notes = []
    for (let i = 0; i < 12; i++) {
      const thread = await f.demo.website.threads.create({ name: `Garden ${i}` })
      notes.push(await thread.send(`<@${f.owner}> Sample ${i} ready`))
    }
    const p = await f.page('phone', {}, { ios: true })
    const origin = `#/c/${f.demo.kimaki.id}`
    await f.go(p, origin)
    const inbox = async () => {
      // A phone's Inbox has no tabs (as Discord's Notifications): the mentions are rows of its one page.
      await p.keyboard.press('Control+i')
      await p.locator('.inbox-panel .notif-open').first().waitFor()
    }
    await inbox()
    const row = p.locator('.inbox-panel .notif-open', { hasText: 'Sample 5 ready' })
    const scroll = () => p.locator('.inbox-panel .panel-body').evaluate(el => el.scrollTop)
    await row.evaluate(el => el.scrollIntoView({ block: 'center' }))
    const top = await scroll()
    expect(top).toBeGreaterThan(0)
    await row.tap()
    await p.locator('.chat-history .highlight').waitFor()
    await notes[5]!.delete()
    await f.hub.events.flush()
    await p.goBack()
    await expect.poll(() => new URL(p.url()).hash).toBe(origin)
    // Back brings the page back.
    await p.locator('.inbox-panel .notif-open').first().waitFor()
    expect(await row.count()).toBe(0)
    expect(await scroll()).toBeCloseTo(top, 0)
    expect(await p.locator('.inbox-panel [data-mention] :focus').count()).toBe(0)
  } finally { await f.stop() }
}, 30_000)

test.skipIf(!ready)('keyboard Undo returns focus to the same mention through the delayed dismissal', async () => {
  const f = await startFold()
  const hold = Promise.withResolvers<void>()
  try {
    await f.demo.website.send(`<@${f.owner}> Collect the samples`)
    await f.demo.website.send(`<@${f.owner}> Other note`)
    const p = await f.page('desktop', { mentionsDensity: 'all' })
    await p.route('**/client/mentions/dismiss', async route => { await hold.promise; await route.continue() })
    await f.go(p, '#/inbox')
    const row = p.locator('.mentions-page .cm-row', { hasText: 'Collect the samples' })
    await row.hover()
    await row.getByRole('button', { name: 'Dismiss', exact: true }).click()
    await p.locator('.cm-toast').getByRole('button', { name: 'Undo' }).press('Enter')
    const focused = () => row.locator('.cm-main:focus').count()
    expect.soft(await focused()).toBe(1)
    const restored = p.waitForResponse('**/client/mentions/restore')
    hold.resolve()
    await restored
    await expect.poll(focused, { timeout: 2000 }).toBe(1)
    expect(await row.count()).toBe(1)
  } finally { hold.resolve(); await f.stop() }
}, 30_000)
