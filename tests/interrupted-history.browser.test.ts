import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold, elsewhere: string
const notes: string[] = []
const check = test.skipIf(!behaviour)
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  for (let i = 0; i < 166; i++) notes.push((await f.demo.website.send(`Greenhouse ${i}\nInventory`)).id)
  for (let i = 0; i < 37; i++) elsewhere = (await f.demo.kimaki.send(`Watering ${i}\nSupplies`)).id
}, 40_000)
afterAll(async () => { await f?.stop() })

async function held(kind: 'link' | 'earlier' | 'unread' | 'gap', fail: boolean) {
  const p = await f.page('phone', {}, { ios: true })
  const channel = f.demo.website.id
  const gate = Promise.withResolvers<void>()
  const before = (u: URL) => u.pathname.endsWith(`/channels/${channel}/messages`) &&
    (u.searchParams.has('before') || (kind === 'gap' && u.searchParams.has('after')))
  if (kind === 'unread') await rewriteState(p, state => ({ ...state, read: { ...state.read, [channel]: notes[0] } }))
  // The stretch he left off in cannot be read as the chat opens: it opens at the newest, with the way back in its bar.
  const around = (u: URL) => u.pathname.endsWith(`/channels/${channel}/messages`) && (u.searchParams.has('before') || u.searchParams.has('after'))
  if (kind === 'unread') await p.route(around, route => route.fulfill({ status: 503, json: { error: 'History unavailable' } }))
  await f.go(p, `#/c/${channel}`)
  const pane = p.locator('.chat-history').first()
  await pane.locator(`#m-${notes.at(-1)}`).waitFor()
  await pane.evaluate(async el => {
    el.scrollTop -= 315
    await new Promise(requestAnimationFrame)
    await new Promise(requestAnimationFrame)
  })
  if (kind === 'gap') {
    await p.evaluate(hash => { location.hash = hash }, `#/c/${channel}/${notes[0]}`)
    await pane.locator('[data-gap]').waitFor({ state: 'attached', timeout: 2500 })
    await pane.locator('.highlight').waitFor({ state: 'detached', timeout: 3500 })
    await pane.locator('[data-gap]').evaluate(el => el.scrollIntoView({ block: 'center' }))
  }
  if (kind === 'unread') {
    await p.locator('.new-bar-jump').waitFor()
    await p.unroute(around)
  }
  let paused = false, calls = 0
  await p.route(before, async route => {
    if (++calls !== 1) return route.fallback()
    paused = true
    await gate.promise
    if (fail) await route.fulfill({ status: 503, json: { error: 'History unavailable' } })
    else await route.fallback()
  })
  const release = async () => {
    const done = p.waitForResponse(r => before(new URL(r.url())), { timeout: 3000 })
    gate.resolve()
    await done
    await p.waitForTimeout(500)
  }
  const menu = p.locator('.chat-header .menu').first()
  if (kind === 'link') await p.evaluate(hash => { location.hash = hash }, `#/c/${channel}/${notes[0]}`)
  else if (kind === 'unread') await p.locator('.new-bar-jump').tap({ timeout: 2500 })
  else if (kind === 'gap') await pane.dispatchEvent('wheel', { deltaY: 12 })
  else await pane.getByLabel('Load earlier messages').evaluate(el => (el as HTMLButtonElement).click())
  await expect.poll(() => paused, { timeout: 3000 }).toBe(true)
  const errors = p.getByText(/Could not load (?:that message|history|messages)|Could not reach the first new message/)
  const cleanup = async () => { gate.resolve(); await p.context().close() }
  return { p, channel, pane, menu, release, errors, calls: () => calls, cleanup }
}

for (const kind of ['link', 'earlier', 'unread'] as const) check(`a failed ${kind} request cannot follow Back to another chat`, async () => {
  const { p, channel, pane, menu, release, errors, cleanup } = await held(kind, true)
  try {
    await menu.tap()
    await p.locator(`.sidebar.open [data-nav="${f.demo.kimaki.id}"]`).first().tap()
    const tail = pane.locator(`#m-${elsewhere}`)
    await tail.waitFor()
    await pane.evaluate(el => { el.scrollTop -= 285 })
    const top = () => tail.evaluate(el => el.getBoundingClientRect().top)
    const at = await top()
    const seen = (await f.hub.store.readState(f.owner))[channel]
    await release()
    expect(await top()).toBeCloseTo(at, 0)
    expect(await errors.count()).toBe(0)
    expect(await pane.locator('.highlight').count()).toBe(0)
    expect((await f.hub.store.readState(f.owner))[channel]).toBe(seen)
    expect(new URL(p.url()).hash).toBe(`#/c/${f.demo.kimaki.id}`)
  } finally { await cleanup() }
}, 16_000)

for (const [kind, fail] of [['link', true], ['earlier', true], ['unread', false], ['gap', true]] as const) check(`Back and a same-turn link supersede ${kind} paging`, async () => {
  const { p, channel, pane, menu, release, errors, calls, cleanup } = await held(kind, fail)
  try {
    const id = notes[140]!
    // Request the new target in the same synchronous turn as Back, before
    // the visibility observer can deliver the cover notification.
    const covered = await menu.evaluate((el, hash) => {
      const chat = el.closest('.chat')!
      const seen = new Promise<boolean>(resolve => {
        const observer = new MutationObserver(() => {
          observer.disconnect()
          resolve(location.hash === hash)
        })
        observer.observe(chat, { attributes: true, attributeFilter: ['aria-hidden'] })
      })
      ;(el as HTMLButtonElement).click()
      location.hash = hash
      return seen
    }, `#/c/${channel}/${id}`)
    expect(covered).toBe(true)
    const hit = pane.locator(`#m-${id}.highlight`)
    await hit.waitFor({ timeout: 2300 })
    const top = () => hit.evaluate(el => el.getBoundingClientRect().top)
    const at = await top()
    const seen = (await f.hub.store.readState(f.owner))[channel]
    await release()
    expect.soft(await top()).toBeCloseTo(at, 0)
    expect.soft(await errors.count()).toBe(0)
    expect.soft(await pane.locator('.highlight').count()).toBe(1)
    expect(await p.locator('.sidebar.open').count()).toBe(0)
    expect((await f.hub.store.readState(f.owner))[channel]).toBe(seen)
    expect(calls()).toBe(1)
  } finally { await cleanup() }
}, 16_000)

check('a current history failure still offers Retry and preserves the anchor on success', async () => {
  const { pane, release, errors, calls, cleanup } = await held('earlier', true)
  try {
    const tail = pane.locator(`#m-${notes.at(-1)}`)
    const y = () => tail.evaluate(el => el.getBoundingClientRect().top)
    const at = await y()
    await release()
    expect(await errors.count()).toBe(1)
    expect.soft(await y()).toBeCloseTo(at, 0)
    await errors.evaluate(el => el.closest('button')!.click())
    await pane.locator(`#m-${notes[95]}`).waitFor({ state: 'attached', timeout: 2000 })
    expect(await errors.count()).toBe(0)
    expect(await y()).toBeCloseTo(at, 0)
    expect(calls()).toBe(2)
  } finally { await cleanup() }
}, 15_000)
