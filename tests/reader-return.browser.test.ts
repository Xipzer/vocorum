import { expect, test } from 'vitest'
import { ready, startFold } from './fold-kit.ts'

test.skipIf(!ready)('a new thread above a moving phone list does not strand the NEW jump', async () => {
  const f = await startFold()
  try {
    const c = f.demo.website
    const unread = await c.threads.create({ name: 'Earlier review' })
    await unread.send('First note')
    for (let n = 0; n < 48; n++) await c.threads.create({ name: `Other review ${n}` })
    const p = await f.page('phone', {}, { ios: true })
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header .menu').tap()
    const list = p.locator('.sidebar.open .channel-list')
    await list.waitFor()
    await unread.send('Read this first')
    const row = list.locator(`[data-nav="${unread.id}"].unread`)
    await row.waitFor()
    await p.locator('.list-pill-dock.bottom .list-pill').tap()
    await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(20)
    await c.threads.create({ name: 'Arrived above the reader' })
    await expect.poll(() => row.evaluate(el => {
      const r = el.getBoundingClientRect(), view = el.closest('.channel-list')!.getBoundingClientRect()
      return r.top >= view.top && r.bottom <= view.bottom
    })).toBe(true)
  } finally { await f.stop() }
}, 60_000)

test.skipIf(!ready)('returning above a burst restores the first visible row and NEW without reading the tail', async () => {
  const f = await startFold()
  try {
    const a = await f.demo.website.threads.create({ name: 'Activity while away' })
    for (let n = 0; n < 32; n++) await a.send(`Review ${n}\nA second line\nA third line`)
    const prior = await a.send('Last read')
    const read = async () => (await f.hub.store.readState(f.owner))[a.id]
    const p = await f.page('desktop')
    await f.go(p, `#/c/${a.id}`)
    await expect.poll(read).toBe(prior.id)
    const list = p.locator('.chat-history')
    await list.hover()
    await p.mouse.wheel(0, -950)
    await expect.poll(() => list.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeGreaterThan(800)
    // WebKit animates the wheel: his place is where it comes to rest.
    let last = NaN
    await expect.poll(async () => { const at = await list.evaluate(el => el.scrollTop), still = at === last; last = at; return still }, { interval: 120 }).toBe(true)
    const place = await list.evaluate(el => {
      const top = el.getBoundingClientRect().top
      const row = [...el.querySelectorAll('[id^="m-"]')].find(r => r.getBoundingClientRect().top >= top)!
      return { id: row.id, y: row.getBoundingClientRect().top - top }
    })
    const open = (id: string) => p.locator(`.sidebar [data-nav="${id}"]`).first().click()
    await open(f.demo.kimaki.id)
    await p.locator(`#${place.id}`).waitFor({ state: 'detached' })
    // More than the 100 rows retained in a closed chat.
    const first = await a.send('First unread')
    for (let n = 0; n < 103; n++) await a.send(`Update ${n}\nMore text`)
    await f.hub.events.flush()
    await open(a.id)
    await p.locator(`#${place.id}`).waitFor()
    await expect.poll(() => list.evaluate((el, at) => document.getElementById(at.id)!.getBoundingClientRect().top - el.getBoundingClientRect().top, place)).toBeCloseTo(place.y, 0)
    await p.locator('.new-bar-jump').click()
    await p.locator(`#m-${first.id}.highlight`).waitFor()
    await p.waitForTimeout(600) // Beyond the batched read acknowledgement.
    expect(await read()).toBe(prior.id)
  } finally { await f.stop() }
}, 60_000)

test.skipIf(!ready)('a live arrival under the phone list is only read on returning to the visible end', async () => {
  const f = await startFold()
  try {
    const t = await f.demo.website.threads.create({ name: 'Covered chat' })
    const prior = await t.send('Visible first')
    const read = async () => (await f.hub.store.readState(f.owner))[t.id]
    const p = await f.page('phone', {}, { ios: true })
    await f.go(p, `#/c/${t.id}`)
    await expect.poll(read).toBe(prior.id)
    await p.locator('.chat-header .menu').tap()
    const row = p.locator(`.sidebar.open [data-nav="${t.id}"]`).first()
    await row.waitFor()
    const next = await t.send('While the list is open')
    await p.locator(`#m-${next.id}`).waitFor({ state: 'attached' })
    await p.waitForTimeout(600)
    expect(await read()).toBe(prior.id)
    await row.tap()
    await expect.poll(read).toBe(next.id)
  } finally { await f.stop() }
}, 30_000)
