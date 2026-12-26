import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { await f?.stop() })

for (const kind of ['command', 'file'] as const)
test.skipIf(!behaviour)(`a late ${kind} reply cannot reverse a wheel pan up a thread`, async () => {
  const chat = await f.demo.kimaki.threads.create({ name: 'Reading during an answer' })
  for (let i = 0; i < 36; i++) await chat.send(`Note ${i}\nSecond line\nThird line`)
  const p = await f.page('desktop')
  let sent = false
  const release = Promise.withResolvers<void>()
  try {
    const path = kind === 'command' ? '/client/commands' : `/client/channels/${chat.id}/messages`
    await p.route(url => url.pathname === path, async route => {
      if (route.request().method() !== 'POST') return route.continue()
      sent = true
      await release.promise
      await route.continue()
    })
    await f.go(p, `#/c/${chat.id}`)
    const pane = p.locator('.app > .chat .chat-history')
    await pane.getByText(/Note 35/).first().waitFor()
    const composer = p.locator('.composer').first()
    if (kind === 'command') {
      await composer.locator('textarea').first().fill('/abort')
      await p.locator('.slash-item', { hasText: '/abort' }).first().click()
      await composer.locator('textarea').first().press('Enter')
    } else {
      await composer.locator('input[type=file]').first().setInputFiles({ name: 'memo.txt', mimeType: 'text/plain', buffer: Buffer.from('Checking') })
      await p.locator('.composer-box .upload-tile:not(.busy):not(.failed)').waitFor()
      await composer.locator('textarea').first().press('Enter')
    }
    await expect.poll(() => sent).toBe(true)
    await pane.hover()
    await expect.poll(() => pane.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBe(0)
    const top = () => pane.evaluate(el => el.scrollTop)
    const start = await top()
    await p.mouse.wheel(0, -120)
    await p.waitForFunction(y => document.querySelector('.chat-history')!.scrollTop === y, start - 120)
    const response = p.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === 'POST')
    const row = pane.locator('.message:not(.sending)', { hasText: kind === 'command' ? 'Running /abort' : 'memo.txt' })
    release.resolve()
    for (let i = 0; i < 20 && !await row.count(); i++) {
      await p.mouse.wheel(0, -4)
      await p.evaluate(() => new Promise(requestAnimationFrame))
    }
    expect((await response).ok()).toBe(true)
    await row.first().waitFor({ state: 'attached' })
    await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    expect(await top()).toBeLessThanOrEqual(start - 120)
  } finally {
    release.resolve()
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour || engine !== 'chromium')('a finger moves the list before any history rows are inserted', async () => {
  const chat = await f.demo.kimaki.threads.create({ name: 'Touch through a page boundary' })
  const ids: string[] = []
  for (let i = 0; i < 80; i++) ids.push((await chat.send(`Note ${i}\nSecond line`)).id)
  const p = await f.page({ width: 1032, height: 1376 }, {}, { ios: true, touch: true })
  const release = Promise.withResolvers<void>()
  try {
    let requested = false
    const older = (u: URL) => u.pathname.endsWith(`/channels/${chat.id}/messages`) && u.searchParams.has('before')
    await p.route(older, async route => {
      requested = true
      await release.promise
      await route.continue()
    })
    await f.go(p, `#/c/${chat.id}`)
    const pane = p.locator('.chat-history').first()
    await pane.locator(`#m-${ids.at(-1)}`).waitFor()
    await expect.poll(() => pane.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBe(0)
    const start = await pane.evaluate(el => el.scrollTop)
    const rect = (await pane.boundingBox())!
    expect(start).toBeGreaterThan(140)
    expect(start).toBeLessThanOrEqual(2 * rect.height)
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    for (let step = 1; step <= 12; step++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + 10 * step }] })
      await p.evaluate(() => new Promise(requestAnimationFrame))
    }
    expect.soft(requested).toBe(true)
    const during = await pane.evaluate(el => el.scrollTop)
    expect.soft(during).toBeLessThan(start)
    expect.soft(during).toBeGreaterThanOrEqual(start - 120)
    const response = p.waitForResponse(r => older(new URL(r.url())))
    release.resolve()
    expect((await response).ok()).toBe(true)
    for (let step = 13; step <= 18; step++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + 10 * step }] })
      await p.evaluate(() => new Promise(requestAnimationFrame))
    }
    expect.soft(await pane.locator(`#m-${ids[0]}`).count()).toBe(0)
    expect.soft(await pane.evaluate(el => el.scrollTop)).toBeLessThan(during)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await pane.locator(`#m-${ids[0]}`).waitFor({ state: 'attached' })
  } finally {
    release.resolve()
    await p.context().close()
  }
}, 60_000)

// A row can disappear under a resting finger. Its touchend still goes to that
// node, but no longer bubbles to the window. The OS can also keep the lift.
for (const end of ['removed row', 'background', 'second finger'] as const)
test.skipIf(!behaviour || engine !== 'chromium')(`an interrupted finger releases pending history: ${end}`, async () => {
  const chat = await f.demo.kimaki.threads.create({ name: 'Reading during an edit' })
  const ids: string[] = []
  for (let i = 0; i < 80; i++) ids.push((await chat.send(`Row ${i}\nAnother line`)).id)
  const p = await f.page({ width: 1032, height: 1376 }, {}, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${chat.id}`)
    const pane = p.locator('.chat-history').first()
    await pane.locator(`#m-${ids.at(-1)}`).waitFor()
    await expect.poll(() => pane.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBe(0)
    const row = pane.locator(`#m-${ids.at(-6)} .markdown`).first()
    const response = p.waitForResponse(r => {
      const u = new URL(r.url())
      return u.pathname.endsWith(`/channels/${chat.id}/messages`) && u.searchParams.has('before')
    })
    await row.evaluate(target => {
      const { left, top } = target.getBoundingClientRect()
      const fire = (type: string, dy: number) => {
        const t = new Touch({ identifier: 9, target, clientX: left + 10, clientY: top + dy })
        target.dispatchEvent(new TouchEvent(type, { touches: type === 'touchend' ? [] : [t], changedTouches: [t], bubbles: true }))
      }
      fire('touchstart', 0)
      fire('touchmove', 20)
      Object.assign(window, { finish: (pinch: boolean) => {
        if (pinch) {
          const other = target.closest('.chat-history')!.querySelector('.message')!
          const first = new Touch({ identifier: 9, target, clientX: left + 10, clientY: top + 20 })
          const second = new Touch({ identifier: 10, target: other, clientX: left + 50, clientY: top + 70 })
          other.dispatchEvent(new TouchEvent('touchstart', { touches: [first, second], changedTouches: [second], bubbles: true }))
          other.dispatchEvent(new TouchEvent('touchend', { touches: [first], changedTouches: [second], bubbles: true }))
        } else target.replaceWith(target.cloneNode(true))
        fire('touchend', 20)
      } })
    })
    expect((await response).ok()).toBe(true)
    expect(await pane.evaluate(el => el.hasAttribute('data-held'))).toBe(true)
    expect(await p.evaluate(() => document.documentElement.hasAttribute('data-moving'))).toBe(true)
    await p.evaluate(end => {
      if (end === 'background') window.dispatchEvent(new Event('vocorum:resumed'))
      else (window as unknown as { finish: (pinch: boolean) => void }).finish(end === 'second finger')
    }, end)
    expect.soft(await pane.evaluate(el => el.hasAttribute('data-held'))).toBe(false)
    expect.soft(await p.evaluate(() => document.documentElement.hasAttribute('data-moving'))).toBe(false)
    await pane.locator(`#m-${ids[0]}`).waitFor({ state: 'attached' })
  } finally { await p.context().close() }
}, 60_000)
