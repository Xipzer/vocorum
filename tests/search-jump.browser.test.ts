import { expect, test } from 'vitest'
import { ready, startFold } from './fold-kit.ts'

test.skipIf(!ready)('changing the search supersedes a cold reply jump before selection', async () => {
  const f = await startFold()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  try {
    const target = await f.demo.website.threads.create({ name: 'Seed trays' })
    const seed = await target.send('First note')
    const reply = await seed.reply('Trellis checklist')
    await f.demo.website.send('Orchard record')
    const p = await f.page('desktop')
    const origin = `#/c/${f.demo.kimaki.id}`
    let paused = false
    const url = `**/channels/${target.id}/messages?*`
    await p.route(url, async route => {
      const response = await route.fetch()
      paused = true
      await held
      await route.fulfill({ response })
    })
    await f.go(p, origin)
    const before = (await f.hub.store.readState(f.owner))[target.id]
    const draft = p.locator('.composer textarea').first()
    await draft.fill('Original draft')
    await p.keyboard.press('Control+Shift+F')
    const field = p.locator('.search-page-field input')
    await field.fill('Trellis')
    await p.locator(`[data-result="${reply.id}"]`).click()
    await expect.poll(() => paused).toBe(true)
    expect.soft(new URL(p.url()).hash).toBe(origin)
    await field.fill('Orchard')
    await p.locator('.search-panel .result', { hasText: 'Orchard record' }).waitFor()
    const completed = p.waitForResponse(url)
    release()
    await completed
    await p.waitForTimeout(550) // Beyond both the Jump delay and a batched read.
    expect(new URL(p.url()).hash).toBe(origin)
    expect(await p.locator(`#m-${reply.id}.highlight`).count()).toBe(0)
    expect(await draft.inputValue()).toBe('Original draft')
    expect(await field.inputValue()).toBe('Orchard')
    expect((await f.hub.store.readState(f.owner))[target.id]).toBe(before)
  } finally { release(); await f.stop() }
}, 30_000)

test.skipIf(!ready)('a late search cannot restore a deleted reply or pair a hit with another channel', async () => {
  const f = await startFold()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  try {
    const c = f.demo.website
    const seed = await c.send('Planting plan')
    const reply = await seed.reply('Trellis removed')
    const moved = await c.send('Trellis mismatched')
    const kept = await c.send('Trellis kept')
    const p = await f.page('desktop')
    let paused = false
    await p.route('**/client/search?*', async route => {
      if (new URL(route.request().url()).searchParams.get('q') !== 'Trellis') return route.continue()
      const json = await (await route.fetch()).json()
      for (const r of json.results) if (r.message.id === moved.id) r.channel.id = f.demo.kimaki.id
      paused = true
      await held
      await route.fulfill({ json })
    })
    await f.go(p, `#/c/${c.id}`)
    await p.keyboard.press('Control+Shift+F')
    await p.locator('.search-page-field input').fill('Trellis')
    await expect.poll(() => paused).toBe(true)
    await reply.delete()
    await p.locator(`#m-${reply.id}`).waitFor({ state: 'detached' })
    release()
    await p.locator(`[data-result="${kept.id}"]`).waitFor()
    expect.soft(await p.locator(`[data-result="${reply.id}"]`).count()).toBe(0)
    expect(await p.locator(`[data-result="${moved.id}"]`).count()).toBe(0)
  } finally { release(); await f.stop() }
}, 30_000)

test.skipIf(!ready)('a failed search jump retries from the original pane without losing the draft', async () => {
  const f = await startFold()
  try {
    const thread = await f.demo.website.threads.create({ name: 'Seed trays' })
    const message = await thread.send('Thyme notes')
    const p = await f.page('phone', {}, { ios: true })
    const origin = `#/c/${f.demo.kimaki.id}`
    await f.go(p, origin)
    const draft = p.locator('.composer textarea').first()
    await draft.fill('Original draft')
    await p.keyboard.press('Control+Shift+F')
    const field = p.locator('.search-page-field input')
    await field.fill('Thyme')
    const url = `**/channels/${thread.id}/messages?*`
    // The press asks for it, and the tap again if that has failed by then.
    await p.route(url, route => route.fulfill({ status: 503, json: { error: 'Try again' } }))
    const failed = p.waitForResponse(url)
    await p.locator(`[data-result="${message.id}"]`).tap()
    await failed
    expect(new URL(p.url()).hash).toBe(origin)
    expect(await field.inputValue()).toBe('Thyme')
    const retry = p.getByRole('button', { name: 'Retry' })
    await retry.waitFor()
    await p.unroute(url)
    await retry.tap()
    await p.locator(`.app > .chat #m-${message.id}.highlight`).waitFor()
    expect(new URL(p.url()).hash).toBe(`#/c/${thread.id}`)
    await p.goBack()
    await expect.poll(() => draft.inputValue()).toBe('Original draft')
  } finally { await f.stop() }
}, 30_000)

test.skipIf(!ready)('a denied first page withdraws the hit instead of opening the channel or offering Retry', async () => {
  const f = await startFold()
  try {
    const t = await f.demo.website.threads.create({ name: 'Temporary plot' })
    const message = await t.send('Birch inspection')
    const p = await f.page('desktop')
    const origin = `#/c/${f.demo.kimaki.id}`
    await f.go(p, origin)
    await p.keyboard.press('Control+Shift+F')
    await p.locator('.search-page-field input').fill('Birch')
    const url = `**/channels/${t.id}/messages?*`
    await p.route(url, r => r.fulfill({ status: 403, json: { error: 'No longer readable' } }))
    const hit = p.locator(`[data-result="${message.id}"]`)
    const denied = p.waitForResponse(url)
    await hit.click()
    await denied
    await expect.poll(() => hit.count()).toBe(0)
    await p.getByRole('alert').filter({ hasText: 'Could not open that message.' }).waitFor()
    expect(await p.getByRole('button', { name: 'Retry' }).count()).toBe(0)
    expect(new URL(p.url()).hash).toBe(origin)
  } finally { await f.stop() }
}, 30_000)

for (const way of ['a search result', 'a link', 'a link he presses', 'a link copied here', 'the source of a forward', 'a mention in the Inbox'] as const)
  test.skipIf(!ready)(`${way} in a chat not opened yet asks for the chat and for the message's place together, once each`, async () => {
    const f = await startFold()
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    try {
      const target = await f.demo.website.threads.create({ name: 'Seed trays' })
      const seed = await target.send(`Trellis checklist <@${f.owner}>`)
      await f.demo.website.send(`https://discord.com/channels/${f.hub.options.config.guildId}/${target.id}/${seed.id}`)
      // As Copy Message Link gives it, from another address of the hub than this window's.
      if (way === 'a link copied here') await f.demo.website.send(`http://hub.example.com/#/c/${target.id}/${seed.id}`)
      await seed.forward(f.demo.website)
      for (let i = 0; i < 160; i++) await target.send(`Tray ${i}`)
      const p = await f.page('desktop'), asked: string[] = []
      await p.route(`**/channels/${target.id}/messages?*`, async (route) => {
        const q = new URL(route.request().url()).searchParams
        asked.push(q.has('before') ? 'before' : q.has('after') ? 'after' : 'newest')
        const response = await route.fetch()
        await held
        await route.fulfill({ response }).catch(() => {})
      })
      await f.go(p, `#/c/${way === 'a link he presses' || way === 'a link copied here' || way === 'the source of a forward' ? f.demo.website.id : f.demo.kimaki.id}`)
      if (way === 'a link') await p.evaluate((to) => { location.hash = to }, `#/c/${target.id}/${seed.id}`)
      else if (way === 'a link he presses' || way === 'a link copied here') await p.locator(`.message a[href*="${seed.id}"]`).last().click()
      else if (way === 'the source of a forward') await p.locator('.forwarded .link-button').last().click()
      else if (way === 'a mention in the Inbox') {
        await p.locator('.inbox-button').click()
        await p.locator(`.cm-main[data-opens="${target.id}"]`, { hasText: 'Trellis' }).click()
      }
      else {
        await p.keyboard.press('Control+Shift+F')
        await p.locator('.search-page-field input').fill('Trellis')
        await p.locator(`[data-result="${seed.id}"]`).click()
      }
      // (The hub's greeting may ask for the newest page once more.)
      await expect.poll(() => [...new Set(asked)].sort()).toEqual(['after', 'before', 'newest'])
      release()
      await p.locator(`#m-${seed.id}.highlight`).waitFor()
      // What was asked ahead is what he gets: its stretch is not asked for again (pages above him may be).
      expect(asked.filter((a) => a === 'after')).toHaveLength(1)
    } finally { release(); await f.stop() }
  }, 60_000)
