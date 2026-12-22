// A message sent in the instant the outbox finishes the one before goes too. It asked for another look at the
// list after the last one was taken and before the outbox was free, and stood there until the next send.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)('a message sent as the outbox finishes the one before is sent', async () => {
  const p = await f.page('desktop')
  try {
    // Enter is pressed a few steps after the outbox gave back its lock: `steps` says how many.
    await p.addInitScript(() => {
      const w = window as unknown as { steps: number | null; filled: () => void }
      w.steps = null
      const request = navigator.locks.request.bind(navigator.locks) as (name: string, run: () => unknown) => Promise<unknown>
      Object.defineProperty(LockManager.prototype, 'request', { value: (name: string, run: () => unknown) => {
        const steps = w.steps
        if (name !== 'vocorum-outbox' || steps === null) return request(name, run)
        w.steps = null
        const asked = request(name, async () => { const all = await run(); await new Promise<void>((go) => { w.filled = go }); return all })
        void asked.then(async () => {
          for (let i = 0; i < steps; i++) await null
          document.querySelector('.composer textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
        })
        return asked
      } })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.reload()
    const box = p.locator('.composer textarea').first()
    const taken = () => f.hub.twin.prisma.message.findMany({ where: { channelId: f.demo.website.id, authorId: f.owner }, orderBy: { id: 'asc' } }).then((all) => all.map((m) => m.content))
    const sent: string[] = []
    for (let steps = 0; steps < 8; steps++) {
      await p.waitForFunction(async () => !(await navigator.locks.query()).held?.some((l) => l.name === 'vocorum-outbox'))
      await box.fill(`Before ${steps}`)
      await p.evaluate((n) => { (window as unknown as { steps: number }).steps = n }, steps)
      await box.press('Enter')
      sent.push(`Before ${steps}`)
      await expect.poll(taken).toEqual(sent)
      await box.fill(`After ${steps}`)
      await p.waitForFunction(() => 'filled' in window)
      await p.evaluate(() => { const w = window as unknown as { filled?: () => void }; w.filled!(); delete w.filled })
      sent.push(`After ${steps}`)
      await expect.poll(taken, { timeout: 4000, message: `Enter ${steps} steps after` }).toEqual(sent)
    }
  } finally { await p.context().close() }
}, 60_000)
