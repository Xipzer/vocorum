import { expect, test } from 'vitest'
import { ready, startFold } from './fold-kit.ts'

test.skipIf(!ready)('leaving a pending Jump and losing the leading row preserves the next row through a burst', async () => {
  const f = await startFold()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  try {
    const t = await f.demo.website.threads.create({ name: 'Reading notes' })
    const notes = []
    for (let i = 0; i < 72; i++) notes.push(await t.send(`Row ${i}\nSecond line\nThird line`))
    const last = notes.at(-1)!.id
    const read = async () => (await f.hub.store.readState(f.owner))[t.id]
    const p = await f.page('desktop')
    const cursors: string[] = []
    await p.route(`**/channels/${t.id}/messages?*`, async route => {
      const cursor = new URL(route.request().url()).searchParams.get('before')
      if (!cursor) return route.continue()
      cursors.push(cursor)
      const response = await route.fetch()
      await held
      await route.fulfill({ response })
    })
    await f.go(p, `#/c/${t.id}`)
    await expect.poll(read).toBe(last)
    const draft = p.locator('.composer textarea').first()
    await draft.fill('Earlier draft')
    const pane = p.locator('.chat-history')
    await pane.hover()
    await p.mouse.wheel(0, -1000)
    await expect.poll(() => pane.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeGreaterThan(800)
    const go = (id: string) => p.evaluate(id => { location.hash = `#/c/${id}` }, id)
    await go(`${t.id}/${notes[0]!.id}`)
    await expect.poll(() => cursors.length).toBe(1)
    const [first, next] = await pane.evaluate(el => {
      const top = el.getBoundingClientRect().top
      return [...el.querySelectorAll('[id^="m-"]')].map(row => ({ id: row.id.slice(2), y: row.getBoundingClientRect().top - top })).filter(r => r.y >= 0)
    })
    await go(f.demo.kimaki.id)
    await p.locator(`#m-${last}`).waitFor({ state: 'detached' })
    await notes.find(m => m.id === first!.id)!.delete()
    for (let i = 0; i < 104; i++) await t.send(`Update ${i}\nNew note`)
    await f.hub.events.flush()
    release()
    await go(t.id)
    await p.locator(`#m-${next!.id}`).waitFor()
    await p.waitForTimeout(600) // Past the read acknowledgement and the delayed Jump.
    const y = await pane.evaluate((el, id) => document.getElementById(`m-${id}`)!.getBoundingClientRect().top - el.getBoundingClientRect().top, next!.id)
    expect(y).toBeCloseTo(next!.y, 0)
    expect(await pane.locator('.highlight').count()).toBe(0)
    expect(await draft.inputValue()).toBe('Earlier draft')
    expect(await read()).toBe(last)
    expect(new Set(cursors).size).toBe(cursors.length)
  } finally { release(); await f.stop() }
}, 45_000)

test.skipIf(!ready)('a hidden deletion stays out of a saved page before the next fresh response', async () => {
  const f = await startFold()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  try {
    const c = f.demo.website
    const deleted = await c.send('Temporary row')
    const kept = await c.send('Surviving row')
    const p = await f.page('desktop')
    await f.go(p, `#/c/${c.id}`)
    const survivor = p.locator(`#m-${kept.id}`)
    await survivor.waitFor()
    await p.locator(`.sidebar [data-nav="${f.demo.kimaki.id}"]`).first().click()
    await survivor.waitFor({ state: 'detached' })
    await deleted.delete()
    await f.hub.events.flush()
    await p.waitForTimeout(2000) // Let the saved page reach IndexedDB.
    await p.route(`**/channels/${c.id}/messages?*`, async route => { await held; await route.continue() })
    await p.reload()
    await p.locator(`.sidebar [data-nav="${c.id}"]`).first().click()
    await survivor.waitFor()
    expect(await p.locator(`#m-${deleted.id}`).count()).toBe(0)
  } finally { release(); await f.stop() }
}, 30_000)

test.skipIf(!ready)('the two links in a pin notice belong to the pane containing the row', async () => {
  const f = await startFold()
  try {
    const parent = f.demo.kimaki, thread = f.demo.thread
    const p = await f.page('desktop')
    const notices = []
    for (const chat of [parent, thread]) {
      const pin = await chat.send(chat === parent ? 'Parent sample' : 'Child sample')
      await pin.pin()
      const notice = await chat.send('Pin notice')
      notices.push({ pin, notice })
      await p.route(`**/channels/${chat.id}/messages?*`, async route => {
        const json = await (await route.fetch()).json()
        for (const m of json.messages) if (m.id === notice.id) Object.assign(m, {
          type: 6, content: '', message_reference: { message_id: pin.id, channel_id: chat.id },
        })
        await route.fulfill({ json })
      })
    }
    await f.go(p, `#/c/${parent.id}`)
    const main = p.locator('.app > .chat'), split = p.locator('.split-panel')
    const open = () => main.locator('.thread-card').first().click()
    await open()
    await main.locator('.composer textarea').fill('Parent draft')
    await split.locator('.composer textarea').fill('Thread draft')
    for (const index of [1, 0]) {
      const pane = index ? split : main
      const { pin, notice } = notices[index]!
      const row = pane.locator(`#m-${notice.id}.system`)
      await row.getByRole('button', { name: 'a message', exact: true }).click()
      await pane.locator(`#m-${pin.id}.highlight`).waitFor()
      const all = row.getByRole('button', { name: 'See all pinned messages' })
      expect(await all.count()).toBe(1)
      await all.click()
      const panel = p.locator('.pins-panel')
      await panel.getByText(pin.content, { exact: true }).waitFor()
      expect(await panel.getByText(notices[1 - index]!.pin.content, { exact: true }).count()).toBe(0)
      await p.keyboard.press('Escape')
      await panel.waitFor({ state: 'detached' })
      await open()
      expect(await main.locator('.composer textarea').inputValue()).toBe('Parent draft')
      expect(await split.locator('.composer textarea').inputValue()).toBe('Thread draft')
    }
  } finally { await f.stop() }
}, 35_000)
