// One error, drawn one way (ErrorNote.tsx): what failed in a few words on one line, in the
// shared error style (the red bar inside a container's outline on a faint red tint) on the thing that failed,
// never loose red text under it, and Retry built in where it can be tried again. Here: a message the hub
// refused (as a voice note's), on a computer and on an iPad, and the hub out of reach.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

// How an error is drawn: its box, its bar, its line and its buttons.
const drawn = (note: Locator) => note.evaluate((el) => {
  const s = getComputedStyle(el), bar = getComputedStyle(el, '::before').backgroundImage
  const probe = document.body.appendChild(document.createElement('i'))
  probe.style.color = 'var(--danger)'
  const danger = getComputedStyle(probe).color
  probe.remove()
  const text = el.querySelector<HTMLElement>('.error-note-text')
  return {
    shared: el.matches('.error-note[data-edge=failed]'),
    tinted: s.backgroundColor !== 'rgba(0, 0, 0, 0)',
    outlined: s.borderTopWidth === '1px',
    barred: bar.includes(danger),
    oneLine: text ? Math.round(text.getBoundingClientRect().height) <= 20 : false,
    buttons: [...el.querySelectorAll<HTMLElement>('button, a.button')].map((b) => b.innerText.trim()),
  }
})
const sends = (p: Page, status: number, error: string) =>
  p.route('**/client/channels/*/messages', (r) => r.request().method() === 'POST' ? r.fulfill({ status, json: { error } }) : r.fallback())
const write = async (p: Page, text: string) => {
  const box = p.locator('.composer textarea')
  await box.fill(text)
  await box.press('Enter')
}

for (const [name, size, touch] of [['a computer', { width: 1440, height: 900 }, false], ['an iPad', { width: 820, height: 1180 }, true]] as const)
  test.skipIf(!behaviour)(`${name}: a message the hub refused is the shared error under it, Retry first, and says why only when trying again will not help`, async () => {
    const p = await f.page(size, { theme: 'dark' }, touch ? { touch: true, ios: true } : undefined)
    try {
      // A thread of its own: a refusal that stands is kept, and would be the next case's too.
      const t = await f.demo.kimaki.threads.create({ name: `Refused on ${name}` })
      await t.send('A first message')
      await f.go(p, `#/c/${t.id}`)
      await p.locator('.messages .message').first().waitFor()
      await sends(p, 500, 'Bad multipart body')
      await write(p, 'zz-refused once')
      const note = p.locator('.messages .message.unsent .error-note')
      await note.waitFor()
      expect(await drawn(note)).toEqual({ shared: true, tinted: true, outlined: true, barred: true, oneLine: true, buttons: ['Retry', 'Delete'] })
      expect(await note.locator('.error-note-text').innerText()).toBe('Message not sent.')
      // Its raw reason does not change what he would do: it is the note's title only.
      expect(await note.getAttribute('title')).toBe('Bad multipart body')
      // Retry sends again from the note itself.
      await p.unroute('**/client/channels/*/messages')
      await note.getByRole('button', { name: 'Retry' }).click()
      await expect.poll(() => p.locator('.messages .message.unsent').count()).toBe(0)
      await p.locator('.messages .message:not(.sending)', { hasText: 'zz-refused once' }).waitFor()
      // A refusal that stands: no Retry, and it says why, as that is what he would act on.
      await sends(p, 403, 'You cannot send messages here')
      await write(p, 'zz-refused for good')
      await note.waitFor()
      expect(await drawn(note)).toEqual({ shared: true, tinted: true, outlined: true, barred: true, oneLine: true, buttons: ['Delete'] })
      expect(await note.locator('.error-note-text').innerText()).toBe('Can’t be sent: You can’t post here.')
    } finally { await p.context().close() }
  }, 90_000)

test.skipIf(!behaviour)('the hub out of reach: one small pill on one line, and its Retry tries at once', async () => {
  // A phone's browser: the iPhone app's events come through its own bridge, not this socket.
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { touch: true })
  try {
    // The events socket refused from the start, while the case says so. The page's own questions whether the hub is there
    // (line-back.ts) all through it: an answer to one brings the hub back too, often before Retry is pressed.
    let refuse = true
    await p.route('**/client/auth/status', (r) => (r.request().method() === 'HEAD' ? r.abort() : r.fallback()))
    await p.routeWebSocket(/client\/events/, (ws) => { if (refuse) ws.close(); else ws.connectToServer() })
    const cut = Date.now()
    await f.go(p, `#/c/${f.demo.thread.id}`)
    // (Connecting at first, calm; once a try has failed, the error.)
    const note = p.locator('.offline-notice:not(.restarting):not(.leaving)')
    await note.waitFor({ timeout: 15_000 })
    // Discord's pill, not the card other errors are.
    expect(await note.evaluate((el: HTMLElement) => [el.offsetHeight, parseFloat(getComputedStyle(el).borderRadius), el.offsetWidth < 300, el.hasAttribute('data-edge')])).toEqual([32, 16, true, false])
    expect(await note.locator('.offline-words').innerText()).toBe('Couldn’t connect to the hub.')
    // Retry tries now, not when the doubling wait is due: refused from 0 to 9 s, the socket's next try of
    // its own is about 15 s in (0.5, 1, 2, 4 and 8 s apart).
    await p.waitForTimeout(Math.max(0, 9_000 - (Date.now() - cut)))
    refuse = false
    const at = Date.now()
    await note.getByRole('button', { name: 'Retry' }).tap()
    await note.waitFor({ state: 'detached', timeout: 5_000 })
    expect(Date.now() - at).toBeLessThan(2_500)
  } finally { await p.context().close() }
}, 90_000)
