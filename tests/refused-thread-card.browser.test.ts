import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

// The thread changes in the disposable database only. There is no event or
// numbered gap to repair either the cached history or the parent's card.
for (const scenario of ['missing middle', 'missing tail', 'missing at write'] as const) {
  test.skipIf(!behaviour)(`refused delete refreshes the thread card once: ${scenario}`, async () => {
    const { hub, demo, owner } = f
    const parent = demo.kimaki
    const root = await hub.twin.simulateUserMessage({ channelId: parent.id, userId: owner, content: `Topic: ${scenario}` })
    const thread = await parent.threads.create({ name: scenario, startMessage: root.id })
    const first = await thread.send('First reply')
    const second = await hub.twin.simulateUserMessage({ channelId: thread.id, userId: owner, content: 'Second reply' })
    const last = await thread.send('Final reply')
    const middle = scenario === 'missing middle'
    const write = scenario === 'missing at write'
    const target = middle ? second : last
    const tail = middle ? last : second
    const path = `/client/channels/${thread.id}/messages`
    const remove = () => hub.twin.prisma.$transaction([
      hub.twin.prisma.message.delete({ where: { id: target.id } }),
      hub.twin.prisma.channel.update({ where: { id: thread.id }, data: { messageCount: 2, lastMessageId: tail.id } }),
    ])
    const p = await f.page({ width: 1600, height: 1000 }, { theme: middle ? 'dark' : 'vocorum' })
    try {
      const card = p.locator(`.thread-card[href="#/c/${thread.id}"]`)
      const count = card.locator('.thread-card-count')
      const words = card.locator('.thread-card-last')
      const go = (id: string) => p.evaluate(key => { location.hash = `#/c/${key}` }, id)
      const row = p.locator(`#m-${target.id}`)
      await f.go(p, `#/c/${parent.id}`)
      await card.waitFor()
      expect(await count.getAttribute('aria-label')).toBe('3 Messages')
      expect(await words.textContent()).toBe(last.content)
      const originalWriter = await card.locator('.thread-card-author').innerText()
      await go(thread.id)
      await row.waitFor()
      const writes: string[] = [], reads: string[] = []
      p.on('request', request => {
        const url = new URL(request.url())
        if (url.pathname === path || url.pathname === '/client/state') reads.push(url.pathname)
        if (url.pathname.startsWith(`${path}/`) && request.method() !== 'GET') writes.push(`${request.method()} ${url.pathname}`)
      })
      if (write) await p.route(`**${path}/${target.id}/delete-if-unchanged`, async r => {
        await remove()
        await r.fallback()
      })
      const refused = p.waitForResponse(r => new URL(r.url()).pathname === `${path}/${target.id}${write ? '/delete-if-unchanged' : ''}`)
      await row.hover()
      await row.locator('.message-actions').waitFor()
      await p.keyboard.down('Shift')
      await row.locator('.message-actions.shift').getByRole('button', { name: 'Delete Message' }).click()
      await p.keyboard.up('Shift')
      await row.getByRole('button', { name: 'Undo', exact: true }).waitFor()
      if (!write) await remove()
      expect((await refused).status()).toBe(404)
      await row.waitFor({ state: 'detached' })
      const alert = p.locator('.delete-notices [role=alert]')
      await alert.getByText('Couldn’t delete the message.').waitFor()
      await alert.getByRole('button', { name: 'Dismiss' }).click()
      await go(parent.id)
      await card.waitFor()
      expect.soft(await count.getAttribute('aria-label')).toBe('2 Messages')
      expect.soft(await words.textContent()).toBe(tail.content)
      expect.soft((await card.locator('.thread-card-author').innerText()) === originalWriter).toBe(middle)
      await go(thread.id)
      await p.locator(`#m-${first.id}`).waitFor()
      await p.locator(`#m-${tail.id}`).waitFor()
      await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      expect(await row.count()).toBe(0)
      expect(writes).toEqual(write ? [`POST ${path}/${target.id}/delete-if-unchanged`] : [])
      expect(reads).toEqual([path])
    } finally { await p.context().close() }
  }, 30_000)
}
