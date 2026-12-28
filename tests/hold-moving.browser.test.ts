// A message held as the chat glides on under the finger (lines of an agent below it have gone) opens its own menu: what was under
// the finger as it came down counts (Sheet.tsx usePress). What comes in stops under a finger; what goes glides on.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 60_000)
afterAll(async () => { await f?.stop() })

test.skipIf(!behaviour || engine === 'webkit')('phone: a hold that begins as lines under it go is the held message’s', async () => {
  const room = await f.demo.kimaki.threads.create({ name: 'Held as it glides' })
  for (let i = 0; i < 30; i++) await room.send(`Line ${i} of the harbour log`)
  const p = await f.page('phone', {}, { touch: true, ios: true, motion: true })
  try {
    await f.go(p, `#/c/${room.id}`)
    const gone = await room.send('A line of the agent at work\nand another\nand one more\nand the last of them')
    const last = p.locator('.app > .chat .chat-history .message', { hasText: 'Line 29 of' })
    await last.waitFor()
    await p.getByText('and the last of them').last().waitFor()
    await p.waitForTimeout(800)
    // The finger comes down in the glide itself, in the page: from outside it would come too late on a busy computer.
    const held = last.evaluate((row) => new Promise<{ id: string; from: number; to: number }>((done) => {
      const rest = row.getBoundingClientRect().top
      const frame = () => {
        const b = row.getBoundingClientRect()
        if (Math.abs(b.top - rest) < 4) return requestAnimationFrame(frame)
        const x = b.left + 90, y = b.bottom - 6, at = document.elementFromPoint(x, y)!
        at.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 31, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1, clientX: x, clientY: y }))
        const t = new Touch({ identifier: 1, target: at, clientX: x, clientY: y })
        at.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [t], targetTouches: [t], changedTouches: [t] }))
        setTimeout(() => done({ id: at.closest('.message')!.id, from: b.top, to: row.getBoundingClientRect().top }), 450)
      }
      frame()
    }))
    await gone.delete()
    const { id, from, to } = await held
    expect(id).toBe(await last.getAttribute('id'))
    expect(Math.abs(to - from), 'it went from under the finger').toBeGreaterThan(20)
    await p.locator('.sheet[role=menu]').first().waitFor({ timeout: 3000 })
    expect(await p.locator('[data-pressing]').getAttribute('id')).toBe(id)
  } finally { await p.context().close() }
}, 60_000)
