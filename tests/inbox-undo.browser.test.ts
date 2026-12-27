import { expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold } from './fold-kit.ts'
import { holdRow } from './hold-in-view.ts'
import { hubGap } from './hub-gap.ts'

const row = (p: Page, text: string) => p.locator('.mentions-page .cm-row', { hasText: text })
const undo = (p: Page) => p.locator('.cm-toast').getByRole('button', { name: 'Undo' })
async function dismiss(p: Page, text: string) {
  const target = row(p, text)
  await target.hover()
  await target.getByRole('button', { name: 'Dismiss', exact: true }).click()
}
const remembered = (p: Page) => p.evaluate(async () => {
  const { mentions } = await (await fetch('/client/inbox')).json() as { mentions: { message: { id: string } }[] }
  return mentions.map(m => m.message.id)
})
const recover = (p: Page, id: string) => p.evaluate(async id => {
  const response = await fetch('/client/mentions/restore', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message_ids: [id] }) })
  if (!response.ok) throw Error('Synthetic restore failed')
}, id)

for (const theme of ['vocorum', 'dark', 'light']) test.skipIf(!ready)(`two readers: a late dismissal must not undo a newer dismissal (${theme})`, async () => {
  const f = await startFold()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  try {
    const note = await f.demo.website.send(`<@${f.owner}> Parcel ready`)
    await f.demo.website.send(`<@${f.owner}> Unrelated card`)
    const a = await f.page('desktop', { mentionsDensity: 'all', theme })
    const b = await f.page('desktop', { mentionsDensity: 'all', theme })
    for (const p of [a,b]) { await f.go(p, '#/inbox'); await row(p, 'Parcel ready').waitFor() }
    let restores = 0
    a.on('request', request => { if (request.url().endsWith('/client/mentions/restore')) restores++ })
    await a.route('**/client/mentions/dismiss', async r => {
      const response = await r.fetch()
      await held
      await r.fulfill({ response })
    })
    await dismiss(a, 'Parcel ready')
    await row(b, 'Parcel ready').waitFor({ state: 'detached' })
    await undo(a).click()
    await f.go(b, '#/inbox')
    await row(b, 'Unrelated card').waitFor()
    expect(await row(b, 'Parcel ready').count()).toBe(0)
    await recover(b, note.id)
    await row(b, 'Parcel ready').waitFor()
    await dismiss(b, 'Parcel ready')
    await row(a, 'Parcel ready').waitFor({ state: 'detached' })
    const done = a.waitForResponse('**/client/mentions/dismiss')
    release()
    await done
    await a.waitForTimeout(150)
    expect(restores).toBe(0)
    expect(await remembered(a)).not.toContain(note.id)
    for (const p of [a,b]) expect(await row(p, 'Unrelated card').count()).toBe(1)
    await undo(b).click()
    for (const p of [a,b]) await row(p, 'Parcel ready').waitFor()
  } finally { release(); await f.stop() }
}, 30000)

test.skipIf(!ready)('a held Inbox snapshot cannot offer an action on a deleted row or replace a newer reply', async () => {
  const f = await startFold()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  try {
    const deleted = await f.demo.website.send(`<@${f.owner}> Disappearing card`)
    const newer = await f.demo.website.send(`<@${f.owner}> Newer card`)
    const earlier = await f.demo.website.send(`<@${f.owner}> Earlier card`)
    const a = await f.page('desktop', { mentionsDensity: 'all' })
    const b = await f.page('desktop', { mentionsDensity: 'all' })
    await f.go(b, '#/inbox')
    for (const name of ['Earlier card', 'Newer card']) {
      const done = b.waitForResponse('**/client/mentions/dismiss')
      await dismiss(b, name)
      await done
    }
    let captured = 0
    await a.route('**/client/inbox', async route => {
      const response = await route.fetch()
      captured++
      await held
      await route.fulfill({ response })
    }, { times: 1 })
    await f.go(a, '#/inbox')
    await expect.poll(() => captured).toBe(1)
    await deleted.delete()
    await f.hub.events.flush()
    const response = a.waitForResponse('**/client/inbox')
    release()
    await response
    await a.waitForTimeout(150)
    expect.soft(await row(a, 'Disappearing card').count()).toBe(0)

    let finish!: () => void
    const delayed = new Promise<void>(resolve => { finish = resolve })
    try {
      await a.route('**/client/inbox', async route => {
        const response = await route.fetch()
        captured++
        await delayed
        await route.fulfill({ response })
      }, { times: 1 })
      await recover(b, earlier.id)
      await expect.poll(() => captured).toBe(2)
      await recover(b, newer.id)
      await row(a, 'Newer card').waitFor()
      const old = a.waitForResponse('**/client/inbox')
      finish()
      await old
      await a.waitForTimeout(150)
      for (const name of ['Earlier card', 'Newer card']) expect(await row(a, name).count()).toBe(1)
    } finally { finish() }
  } finally { release(); await f.stop() }
}, 30000)

test.skipIf(!ready)('deleted or edited mentions cannot be restored from an old toast', async () => {
  const f = await startFold()
  try {
    const gone = await f.demo.website.send(`<@${f.owner}> Deleted notice`)
    const changed = await f.demo.website.send(`<@${f.owner}> Changed notice`)
    await f.demo.website.send(`<@${f.owner}> Surviving notice`)
    const p = await f.page('desktop', { mentionsDensity: 'all' })
    await f.go(p, '#/inbox')
    let writes = 0
    p.on('request', r => { if (r.url().endsWith('/client/mentions/restore')) writes++ })
    for (const [text, message] of [['Deleted notice', gone], ['Changed notice', changed]] as const) {
      const saved = p.waitForResponse('**/client/mentions/dismiss')
      await dismiss(p, text)
      await saved
      if (message === gone) await gone.delete()
      else await changed.edit('No longer addressed')
      await f.hub.events.flush()
      await p.waitForTimeout(150)
      if (await undo(p).count()) await undo(p).click()
      expect.soft(await row(p, text).count()).toBe(0)
    }
    expect(writes).toBe(0)
    expect(await row(p, 'Surviving notice').count()).toBe(1)
  } finally { await f.stop() }
}, 30000)

test.skipIf(!ready)('a queued Undo loses its target when access is withdrawn before the dismissal returns', async () => {
  const f = await startFold()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  try {
    const thread = await f.demo.website.threads.create({ name: 'Short lived' })
    await thread.send(`<@${f.owner}> Withdrawn card`)
    await f.demo.website.send(`<@${f.owner}> Remaining card`)
    const p = await f.page('desktop', { mentionsDensity: 'all' })
    let writes = 0, pending = false
    p.on('request', r => { if (r.url().endsWith('/client/mentions/restore')) writes++ })
    await p.route('**/client/mentions/dismiss', async r => {
      const response = await r.fetch()
      pending = true
      await held
      await r.fulfill({ response })
    })
    await f.go(p, '#/inbox')
    await dismiss(p, 'Withdrawn card')
    await expect.poll(() => pending).toBe(true)
    await undo(p).click()
    const refresh = p.waitForResponse('**/client/inbox')
    await thread.delete()
    await refresh
    await row(p, 'Remaining card').waitFor()
    release()
    await p.waitForTimeout(150)
    expect(writes).toBe(0)
    expect(await row(p, 'Withdrawn card').count()).toBe(0)
  } finally { release(); await f.stop() }
}, 30000)

// A restart of the hub, which every update brings, is no answer to what he did: what he dismisses in it is gone, in every
// frame, and stays gone; and the Undo he was offered is there after it.
for (const mode of ['computer', 'phone'] as const) test.skipIf(!ready)(`${mode}: mentions dismissed while the hub restarts stay gone, and Undo brings the last one back after it`, async () => {
  const f = await startFold(), phone = mode === 'phone'
  try {
    for (const text of ['The third card', 'The second card', 'The first card']) await f.demo.website.send(`<@${f.owner}> ${text}`)
    const p = await f.page(phone ? 'phone' : 'desktop', phone ? {} : { mentionsDensity: 'all' }, { touch: phone, ios: phone })
    const hub = await hubGap(f, p, phone)
    await f.go(p, '#/inbox')
    const card = (text: string) => phone ? p.locator('.inbox-panel .notif', { hasText: text }) : row(p, text)
    const take = async (text: string) => {
      if (!phone) return dismiss(p, text)
      await holdRow(card(text).locator('.notif-open'))
      await p.locator('.sheet-layer .sheet-item', { hasText: 'Remove Notification' }).tap()
    }
    await card('The third card').waitFor()
    await hub.away({ update: true })
    await take('The first card')
    await card('The first card').waitFor({ state: 'detached' })
    await take('The second card')
    await card('The second card').waitFor({ state: 'detached' })
    await p.evaluate(() => {
      const seen: string[] = (window as unknown as { back: string[] }).back = []
      const look = () => {
        for (const el of document.querySelectorAll('.inbox-panel .notif, .mentions-page .cm-row')) for (const text of ['The first card', 'The second card']) if (el.textContent?.includes(text) && !seen.includes(text)) seen.push(text)
        requestAnimationFrame(look)
      }
      look()
    })
    await hub.back()
    await expect.poll(async () => (await remembered(p)).length).toBe(1)
    await p.waitForTimeout(700)
    expect(await p.evaluate(() => (window as unknown as { back: string[] }).back), 'stood there again').toEqual([])
    await expect.poll(() => card('The third card').count()).toBe(1)
    await undo(p).click()
    await card('The second card').waitFor()
    await expect.poll(async () => (await remembered(p)).length).toBe(2)
  } finally { await f.stop() }
}, 60_000)

// The badge leaves with a dismissed row and comes back with an Undo. A refusal puts back only what is
// still away: once, whatever was undone while it was out, and also for rows the hub answered it kept.
for (const answer of ['refused after Undo', 'kept by the hub'] as const) test.skipIf(!ready)(`a dismissal ${answer} leaves the badge as it was`, async () => {
  const f = await startFold()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  try {
    // First sight counts as read: the mention arrives after the viewer is in.
    await f.demo.website.send(`<@${f.owner}> Earlier card`)
    const p = await f.page('desktop', { mentionsDensity: 'all' })
    await f.go(p, '#/inbox')
    await row(p, 'Earlier card').waitFor()
    await f.demo.website.send(`<@${f.owner}> Counted card`)
    // The mention badges on the channel list.
    const badge = () => p.locator('[data-nav] .badge.num').evaluateAll(items => items.reduce((sum, i) => sum + Number(i.textContent), 0))
    let pending = false
    await p.route('**/client/mentions/dismiss', async r => {
      pending = true
      await held
      if (answer === 'kept by the hub') await r.fulfill({ json: { message_ids: [] } })
      else await r.fulfill({ status: 500, json: { error: 'Not dismissed' } })
    })
    await p.reload()
    await f.go(p, '#/inbox')
    await row(p, 'Counted card').waitFor()
    await expect.poll(badge).toBe(1)
    await dismiss(p, 'Counted card')
    await expect.poll(() => pending).toBe(true)
    if (answer === 'refused after Undo') await undo(p).click()
    const done = p.waitForResponse('**/client/mentions/dismiss')
    release()
    await done
    await row(p, 'Counted card').waitFor()
    await p.waitForTimeout(150)
    expect(await badge()).toBe(1)
  } finally { release(); await f.stop() }
}, 30000)
