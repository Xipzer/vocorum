// A small wheel adjustment belongs to the reader even after momentum ends.
// Exercise other places which can move the conversation after that adjustment.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { appKeyboard, behaviour, engine, overlayOn, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

for (const kind of ['keyboard', 'window'] as const)
  test.skipIf(!behaviour)(`a fine wheel adjustment survives a change of ${kind} height`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: 'Changing the view' })
    for (let i = 0; i < 35; i++) await thread.send(`Row ${i}\nSecond line\nThird line`)
    const last = await thread.send('Newest')
    const keyboard = kind === 'keyboard'
    const p = await f.page({ width: 1376, height: 1032 }, {}, { ios: keyboard, touch: keyboard && engine === 'chromium' })
    try {
      await f.go(p, `#/c/${thread.id}`)
      const pane = p.locator('.app > .chat .chat-history')
      const tail = pane.locator(`#m-${last.id}`)
      await tail.waitFor()
      if (keyboard) {
        await overlayOn(p)
        await p.locator('.composer textarea').first().focus()
      }
      await p.evaluate(() => document.fonts.ready.then(() => undefined))
      const gap = () => pane.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)
      const top = () => pane.evaluate(el => el.scrollTop)
      // The desktop and tablet composer-box uses display: contents. Measure
      // the foot which the keyboard actually lifts in this conversation.
      const foot = () => p.locator('.app > .chat > .chat-foot').first().evaluate(el => el.getBoundingClientRect().top)
      await pane.hover()
      await expect.poll(gap).toBe(0)
      await p.mouse.wheel(0, -2)
      await expect.poll(gap).toBe(2)
      await p.waitForTimeout(300) // The wheel's momentum window has passed.
      const at = await top(), start = await foot()
      expect(start).toBeGreaterThan(300)
      if (keyboard) await appKeyboard(p, 300)
      else await p.setViewportSize({ width: 1376, height: 732 })
      await expect.poll(foot).toBeLessThan(start - 200)
      await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
      // The app keeps the distance to the composer. A computer keeps the top.
      if (keyboard) expect.soft(await gap()).toBe(2)
      else expect.soft(await top()).toBe(at)
      if (keyboard) await appKeyboard(p, 0)
      else await p.setViewportSize({ width: 1376, height: 1032 })
      await expect.poll(foot).toBeCloseTo(start, 0)
      await last.edit('Newest\nOne more line')
      await tail.getByText(/One more line/).waitFor()
      expect(await top()).toBe(at)
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('a wheel interrupts an unread lookup and keeps the same row when its page arrives', async () => {
  const room = f.demo.website
  const ids: string[] = []
  for (let i = 0; i < 106; i++) ids.push((await room.send(`Row ${i}\nSecond line\nThird line`)).id)
  const p = await f.page('desktop')
  const gate = Promise.withResolvers<void>()
  try {
    await rewriteState(p, state => ({ ...state, read: { ...state.read, [room.id]: ids[0]! } }))
    const requests: string[] = []
    // The stretch he left off in cannot be read as the chat opens: it opens at the newest, with the way back in its bar.
    const around = (u: URL) => u.pathname.endsWith(`/channels/${room.id}/messages`) && (u.searchParams.has('before') || u.searchParams.has('after'))
    let refused = 0
    await p.route(around, route => route.fulfill({ status: 503, json: { error: 'Unavailable' } }).then(() => { refused++ }))
    // Nor does it come with the newest page: a hub from before `read=`.
    await p.route(u => u.searchParams.has('read'), route => {
      const url = new URL(route.request().url())
      url.searchParams.delete('read')
      return route.continue({ url: url.href })
    })
    await f.go(p, `#/c/${room.id}`)
    await p.locator('.new-bar-jump').waitFor()
    // It asks for both sides by itself, and again: one of those still on its way would count as the jump's.
    let last = -1
    await expect.poll(async () => { const was = last; last = refused; return refused > 0 && refused === was }, { timeout: 10_000, interval: 400 }).toBe(true)
    await p.route(u => u.pathname.endsWith(`/channels/${room.id}/messages`) && u.searchParams.has('before'), async route => {
      requests.push(new URL(route.request().url()).searchParams.get('before')!)
      await gate.promise
      await route.continue()
    })
    await p.unroute(around)
    const pane = p.locator('.app > .chat .chat-history')
    await pane.locator(`#m-${ids.at(-1)}`).waitFor()
    await p.locator('.new-bar-jump').click()
    await expect.poll(() => requests.length, { timeout: 10_000 }).toBe(1)
    const row = pane.locator(`#m-${ids.at(-5)}`)
    const y = () => row.evaluate(el => el.getBoundingClientRect().top - el.closest('.chat-history')!.getBoundingClientRect().top)
    await pane.hover()
    const start = await y()
    await p.mouse.wheel(0, -40)
    await expect.poll(y).toBe(start + 40)
    // The wheel called the jump off: what it asked for comes, and changes nothing for him.
    const came = p.waitForResponse(r => new URL(r.url()).searchParams.has('before'))
    gate.resolve()
    await (await came).finished()
    await p.waitForTimeout(300)
    await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    expect(await y()).toBe(start + 40)
    // The jump's own stretch once; what else is read is above the rows he moves up to.
    expect(requests.filter(before => before === requests[0]).length).toBe(1)
    expect(await pane.locator('.highlight').count()).toBe(0)
  } finally {
    gate.resolve()
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('wheeling inside a file at the top of the loaded page leaves history alone', async () => {
  const room = await f.demo.kimaki.threads.create({ name: 'Nested scrolling' })
  for (let i = 0; i < 31; i++) await room.send(`Entry ${i}`)
  const sent = await room.send({ content: 'Field notes', files: [{ name: 'notes.txt', attachment: Buffer.from('Line of notes\n'.repeat(80)) }] })
  for (let i = 0; i < 48; i++) await room.send(`After ${i}\nAnother line\nA third\nA fourth`)
  const p = await f.page('desktop')
  try {
    let pages = 0
    p.on('request', r => {
      const u = new URL(r.url())
      if (u.pathname.endsWith(`/channels/${room.id}/messages`) && u.searchParams.has('before')) pages++
    })
    await f.go(p, `#/c/${room.id}`)
    const pane = p.locator('.app > .chat .chat-history')
    const file = pane.locator(`#m-${sent.id} .text-file`)
    await pane.getByText(/After 47/).first().waitFor()
    // His last move was down: nothing is made ready above him, and only a move up of his can ask.
    await pane.getByText(/After 47/).first().hover()
    await p.mouse.wheel(0, 2)
    await p.waitForTimeout(400)
    await pane.evaluate(el => { el.scrollTop = 0 })
    await file.getByRole('button', { name: 'Expand' }).click()
    const body = file.locator('.text-file-body')
    const top = () => body.evaluate(el => el.scrollTop)
    await body.hover()
    await body.evaluate(el => { el.scrollTop = 60 })
    await expect.poll(top).toBe(60)
    expect(await pane.evaluate(el => el.scrollTop)).toBe(0)
    expect(pages).toBe(0)
    await p.mouse.wheel(0, -2)
    await expect.poll(top).toBe(58)
    await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    expect.soft(await pane.evaluate(el => el.scrollTop)).toBe(0)
    expect(pages).toBe(0)
    // A zoom gesture and a sideways pan are not requests for another page.
    // These events probe handling only. All actual movements use native wheels.
    expect(await pane.evaluate(el => [
      { deltaY: -4, ctrlKey: true }, { deltaX: -4 },
    ].map(init => el.dispatchEvent(new WheelEvent('wheel', { ...init, bubbles: true, cancelable: true }))))).toEqual([true, true])
    await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    expect(await pane.evaluate(el => el.hasAttribute('data-prepending'))).toBe(false)
    expect(pages).toBe(0)
    // An upward wheel on the chat itself can still load the previous page at zero.
    await pane.getByText(/After 0\b/).first().hover()
    await p.mouse.wheel(0, -2)
    await expect.poll(() => pages).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a Workspace file lookup inserting history respects the thread reader', async () => {
  const room = await f.demo.kimaki.threads.create({ name: 'Earlier files' })
  const first = await room.send('Earlier notes')
  const ids: string[] = []
  for (let i = 0; i < 78; i++) ids.push((await room.send(`Entry ${i}\nSecond line\nThird line`)).id)
  await room.send({ content: 'Report', files: [{ name: 'report.md', attachment: Buffer.from('Latest report.') }] })
  const p = await f.page({ width: 1600, height: 900 })
  const gate = Promise.withResolvers<void>()
  try {
    let pages = 0
    await p.route(u => u.pathname.endsWith(`/channels/${room.id}/messages`) && u.searchParams.has('before'), async route => {
      pages++
      await gate.promise
      await route.fallback()
    })
    await f.go(p, `#/c/${room.id}?w=`)
    const pane = p.locator('.app > .chat .chat-history')
    const pop = p.locator('.workspace-pop')
    await pop.getByText('Latest report.').waitFor()
    await pop.locator('.wsp-title').click()
    await p.getByText('Find earlier files', { exact: true }).click()
    await expect.poll(() => pages).toBe(1)
    await pane.hover()
    const row = pane.locator(`#m-${ids.at(-5)}`)
    const y = () => row.evaluate(el => el.getBoundingClientRect().top - el.closest('.chat-history')!.getBoundingClientRect().top)
    const start = await y()
    await p.mouse.wheel(0, -40)
    await expect.poll(y).toBe(start + 40)
    gate.resolve()
    await pane.locator(`#m-${first.id}`).waitFor({ state: 'attached' })
    await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    expect(await y()).toBe(start + 40)
    expect(pages).toBe(1)
  } finally {
    gate.resolve()
    await p.context().close()
  }
}, 60_000)
