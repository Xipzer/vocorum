// A jump lights the message it lands on for two seconds. The row draws that from the chat's own
// state: the list makes a new row for the same message when the New messages line above it goes
// (he answers), and a class put on the old row by hand went with it, so a jump to the newest
// message of such a chat, when it was the first unread one, showed no light at all.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, newest: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  // A chat longer than its pane, on a computer and on a phone.
  newest = (await f.demo.website.send(Array.from({ length: 40 }, (_, i) => `Tide table, line ${i + 1}`).join('\n'))).id
}, 60_000)
afterAll(async () => { await f?.stop() })

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!behaviour)(`a jump to the first new message keeps it lit when the New messages line goes, ${size}`, async () => {
    const p = await f.page(size)
    try {
      const dest = f.demo.website.id
      // He has read that chat to its end, and the hub knows it (each case its own start: what the
      // case before read may not have reached the hub, and the line would stand above its message).
      await f.go(p, `#/c/${dest}`)
      await p.locator(`#m-${newest}`).waitFor()
      await p.keyboard.press('Escape')
      await expect.poll(() => p.evaluate(async (chat) => ((await (await fetch('/client/state')).json()) as { read?: Record<string, string> }).read?.[chat], dest)).toBe(newest)
      await p.evaluate(hash => { location.hash = hash }, `#/c/${f.demo.kimaki.id}`)
      await p.waitForFunction(hash => location.hash === hash, `#/c/${f.demo.kimaki.id}`)
      await p.locator(`#m-${newest}`).waitFor({ state: 'detached' })
      // Sent while he is elsewhere: the one unread message of that chat.
      const { id } = await f.demo.website.send('Arrival at the far shore')
      newest = id
      // Looked at from inside the page, with no clock: once the New messages line has stood above
      // the message and has been taken away (seen standing, or its removal from above that row
      // recorded, should both land in one turn), and the list has drawn: is the message still lit?
      const lit = p.evaluate(id => new Promise<boolean>(done => {
        let stood = false
        const watch = new MutationObserver(records => {
          const row = document.getElementById(`m-${id}`)
          if (row?.previousElementSibling?.matches('.new-divider')) { stood = true; return }
          stood ||= records.some(r => (r.nextSibling as Element | null)?.id === `m-${id}` && [...r.removedNodes].some(n => n instanceof Element && n.matches('.new-divider')))
          // His own chat's line: a phone keeps the chat he came from under this one, with its own.
          if (!stood || !row || row.closest('.chat-history')?.querySelector('.new-divider')) return
          watch.disconnect()
          requestAnimationFrame(() => requestAnimationFrame(() => done(document.getElementById(`m-${id}`)!.classList.contains('highlight'))))
        })
        watch.observe(document.body, { childList: true, subtree: true })
      }), id)
      await p.evaluate(hash => { location.hash = hash }, `#/c/${dest}/${id}`)
      // The line stays with a chat opened at its new message, until he answers.
      await p.locator(`.new-divider ~ #m-${id}.highlight`).waitFor()
      await p.locator('.app > .chat .composer textarea').first().fill('Welcome ashore')
      await p.keyboard.press('Enter')
      expect(await lit).toBe(true)
      expect(await p.locator('.chat-history .highlight').count()).toBe(1)
      // And only for its time.
      await p.locator(`#m-${id}.highlight`).waitFor({ state: 'detached' })
      await p.locator(`#m-${id}`).waitFor()
      newest = (await f.demo.website.messages.fetch({ limit: 1 })).first()!.id
    } finally { await p.context().close() }
  }, 30_000)
}
