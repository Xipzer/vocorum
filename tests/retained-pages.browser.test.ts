import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { await f?.stop() })

for (const kind of ['reply', 'starter', 'removed starter'] as const) {
  test.skipIf(!behaviour)(`a hidden thread keeps the latest ${kind} without opening again`, async () => {
    const page = await f.page('desktop')
    try {
      const parent = f.demo.kimaki
      const topic = await parent.send(`Topic ${kind}`)
      const thread = await parent.threads.create({ name: `Saved ${kind}`, startMessage: topic.id })
      const reply = await thread.send('Initial reply')
      const saved = () => page.evaluate(id => new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('vocorum-messages')
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const db = open.result
          const read = db.transaction('pages').objectStore('pages').get(`${localStorage.getItem('messagesOwner')}:${id}`)
          read.onsuccess = () => { db.close(); resolve((read.result?.messages ?? []).map((m: { content: string }) => m.content)) }
          read.onerror = () => { db.close(); reject(read.error) }
        }
      }), thread.id)
      await f.go(page, `#/c/${thread.id}`)
      await page.locator(`#m-${reply.id}`).waitFor()
      await expect.poll(saved, { timeout: 7000 }).toEqual([topic.content, 'Initial reply'])
      await page.evaluate(id => { location.hash = `#/c/${id}` }, f.demo.website.id)
      await page.locator(`#m-${reply.id}`).waitFor({ state: 'detached' })
      const reads: string[] = []
      page.on('request', r => {
        if (new URL(r.url()).pathname.startsWith(`/client/channels/${thread.id}/messages`)) reads.push(r.method())
      })
      if (kind === 'removed starter') await topic.delete()
      else {
        const target = kind === 'reply' ? reply : topic
        await target.edit('Intermediate')
        await target.edit('Latest')
      }
      const expected = kind === 'removed starter' ? ['Initial reply']
        : kind === 'reply' ? [topic.content, 'Latest'] : ['Latest', 'Initial reply']
      await expect.poll(saved, { timeout: 6000 }).toEqual(expected)
      expect(reads).toEqual([])
    } finally {
      await page.context().close()
    }
  }, 30_000)
}
