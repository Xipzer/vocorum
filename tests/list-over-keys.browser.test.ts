// The Workspace's list with the app's keyboard under its search. A phone: fewer hits with each letter leave its top and the
// field where they are, and it takes its new height as the keyboard goes, in that one move. An iPad: it ends over the
// keyboard, and has its whole height again once that has gone.
import type { ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { appKeyboard, behaviour, overlayOn, startFold, type Fold } from './fold-kit.ts'

let f: Fold, work: ThreadChannel
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Fence and gate' })
  for (let i = 0; i < 40; i++) {
    const title = i % 10 ? `Note ${i}` : `Harbour ${i}`
    const r = await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/n${i}`, { method: 'PUT', body: `# ${title}\n\nWords`,
      headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'text/markdown', 'x-ws-kind': 'doc', 'x-ws-title': title, 'x-ws-filename': `n${i}.md` } })
    if (!r.ok) throw new Error(`${r.status} ${await r.text()}`)
  }
}, 90_000)
afterAll(async () => { await f?.stop() })

const places = (p: Page) => p.evaluate(() => {
  const s = document.querySelector('.wsl-sheet')!.getBoundingClientRect(), i = document.querySelector('.wsl-sheet .search input')!.getBoundingClientRect()
  return { top: Math.round(s.top), foot: Math.round(s.bottom), field: Math.round(i.top) }
})
const still = async (p: Page) => {
  let was = ''
  await expect.poll(async () => { const now = JSON.stringify(await places(p)), same = now === was; was = now; return same }, { interval: 200 }).toBe(true)
  return JSON.parse(was) as Awaited<ReturnType<typeof places>>
}
async function open(size: { width: number; height: number }) {
  const p = await f.page(size, { theme: 'dark' }, { ios: true, touch: true })
  await f.go(p, `#/c/${work.id}?w=n1`)
  await overlayOn(p)
  await p.locator('.wsp-title:not(:disabled)').tap()
  await p.locator('.wsl-sheet .search input').waitFor()
  return p
}

test.skipIf(!behaviour)('phone: fewer hits do not take the field down, and the keyboard goes in one move', async () => {
  const p = await open({ width: 440, height: 956 }), field = p.locator('.wsl-sheet .search input')
  try {
    await still(p)
    await field.focus()
    await appKeyboard(p, 347)
    const up = await still(p)
    expect(up.foot).toBe(956 - 347)
    await field.fill('Harb')
    await expect.poll(() => p.locator('.wsl-sheet .wsl-row').count()).toBe(4)
    expect(await still(p)).toEqual(up)
    await field.blur()
    await appKeyboard(p, 0)
    const down = await still(p)
    expect(down.foot).toBe(956)
    expect(down.top, 'as tall as its four hits').toBeGreaterThan(up.top + 100)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('iPad: the list ends over the keyboard, and is whole again once it has gone', async () => {
  const p = await open({ width: 1376, height: 1032 }), field = p.locator('.wsl-sheet .search input')
  try {
    const before = await still(p)
    await field.focus()
    await appKeyboard(p, 498)
    const up = await still(p)
    expect(up.foot).toBeLessThanOrEqual(1032 - 498)
    expect([up.top, up.field]).toEqual([before.top, before.field])
    await field.fill('Note')
    await field.blur()
    await appKeyboard(p, 0)
    expect(await still(p)).toEqual(before)
  } finally { await p.context().close() }
}, 60_000)

// The app says that its keyboard sets off, and then that it moves; nothing else in the page changes its size or scrolls.
test.skipIf(!behaviour)('iPad: the open page ends over the message box, and goes down with it', async () => {
  const p = await open({ width: 1376, height: 1032 }), box = p.locator('.chat textarea').last()
  const keys = (height: number) => p.evaluate(`(async () => {
    const r = document.documentElement
    r.dataset.kbAt = String(Date.now())
    r.style.setProperty('--kb-duration', '250ms')
    r.style.setProperty('--kb-height', '${height}px')
    r.style.setProperty('--kb-cover', '${height}px')
    r.dataset.kb = ${height} ? 'open' : 'closed'
    await new Promise((done) => setTimeout(done, 40))
    r.dataset.kbMoving = String(Date.now())
  })()`)
  const gap = () => p.evaluate(() => Math.round(document.querySelector('.chat .footer')!.getBoundingClientRect().top - document.querySelector('.workspace-pop')!.getBoundingClientRect().bottom))
  try {
    await p.keyboard.press('Escape')
    await p.locator('.wsl-sheet').waitFor({ state: 'detached' })
    const before = await gap()
    await box.focus()
    await keys(498)
    await p.waitForTimeout(700)
    expect(await gap()).toBe(before)
    await box.blur()
    await keys(0)
    await p.waitForTimeout(700)
    expect(await gap()).toBe(before)
  } finally { await p.context().close() }
}, 60_000)
