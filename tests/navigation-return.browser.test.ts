import { expect, test } from 'vitest'
import { ready, startFold } from './fold-kit.ts'

test.skipIf(!ready)('an opening row cannot outlive its thread or a newer message link to the same chat', async () => {
  const f = await startFold()
  try {
    const source = f.demo.kimaki
    const target = await source.send('Original destination')
    for (const action of ['link', 'removed'] as const) {
      const cold = await f.demo.website.threads.create({ name: `Cold thread ${action}` })
      await cold.send('Late reply')
      const p = await f.page('phone', {}, { ios: true })
      let release!: () => void
      const held = new Promise<void>(r => { release = r })
      try {
        const path = `/client/channels/${cold.id}/messages`
        await p.route(u => u.pathname === path, async route => { await held; await route.continue() })
        await f.go(p, `#/c/${source.id}`)
        await p.locator(`#m-${target.id}`).waitFor()
        await p.locator('.chat-header .menu').tap()
        const row = p.locator(`.sidebar.open [data-nav="${cold.id}"]`)
        const started = p.waitForRequest(r => new URL(r.url()).pathname === path)
        await row.tap()
        await started
        if (action === 'link') {
          await p.evaluate(hash => { location.hash = hash }, `#/c/${source.id}/${target.id}`)
          await p.locator(`#m-${target.id}.highlight`).waitFor()
        } else {
          f.hub.events.send('THREAD_DELETE', { id: cold.id, parent_id: cold.parentId, guild_id: cold.guildId }, { channelId: cold.id })
          await row.waitFor({ state: 'detached' })
        }
        const response = p.waitForResponse(r => new URL(r.url()).pathname === path)
        release()
        await (await response).finished()
        // Both the reply and the cold-open deadline have passed.
        await p.waitForTimeout(350)
        expect(p.url()).toMatch(new RegExp(`#/c/${source.id}$`))
        expect(await p.locator('.sidebar.open').count()).toBe(action === 'removed' ? 1 : 0)
      } finally { release(); await p.context().close() }
    }
  } finally { await f.stop() }
}, 60_000)

test.skipIf(!ready)('keyboard navigation returns focus to the visible phone row without moving the list', async () => {
  const f = await startFold()
  try {
    const p = await f.page('phone', {}, { ios: true })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const back = p.locator('.app > .chat .chat-header .menu')
    await back.press('Enter')
    const row = p.locator(`.sidebar.open [data-nav="${f.demo.website.id}"]`).first()
    const list = p.locator('.sidebar .channel-list')
    const top = await list.evaluate(e => e.scrollTop)
    await row.press('Enter')
    await expect.poll(() => back.evaluate(e => e === document.activeElement)).toBe(true)
    await back.press('Enter')
    await expect.poll(() => row.evaluate(e => e === document.activeElement)).toBe(true)
    expect(await list.evaluate(e => e.scrollTop)).toBe(top)
  } finally { await f.stop() }
}, 45_000)
