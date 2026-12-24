// A reply he has started stays with its chat, as Discord's: over a chat switch, and with the words under it over a
// restart. Only the message's id is kept on the device. With the message gone there is nothing to answer.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

type Page = Awaited<ReturnType<Fold['page']>>
let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const bar = (p: Page) => p.locator('.footer .reply-bar')
const said = async (p: Page) => (await bar(p).innerText()).replace(/\s+/g, ' ').trim()
const go = (p: Page, id: string) => p.evaluate((to) => { location.hash = `#/c/${to}` }, id)
const kept = (p: Page) => p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('reply:')).map((k) => localStorage.getItem(k)))
async function reply(p: Page, id: string) {
  await p.locator(`#m-${id}`).click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Reply', exact: true }).click()
  await bar(p).waitFor()
}

test.skipIf(!behaviour)('a chat switch and a restart leave the reply where it was', async () => {
  const th = await f.demo.kimaki.threads.create({ name: 'Kept reply' })
  const asked = await th.send('Which private-words logo?')
  // More than a page of messages after it: it is not among the ones read as the chat opens.
  for (let i = 0; i < 130; i++) await th.send(`later ${i}`)
  const p = await f.page('desktop')
  try {
    const posts: Array<Record<string, unknown>> = []
    p.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith(`/channels/${th.id}/messages`)) posts.push(r.postDataJSON()) })
    await f.go(p, `#/c/${th.id}`)
    await go(p, `${th.id}/${asked.id}`)
    await reply(p, asked.id)
    await bar(p).getByRole('button', { name: '@ ON' }).click()
    const words = await said(p)
    expect(words).toMatch(/^Replying to .+ @ OFF$/)
    await p.locator('.composer textarea').fill('the round one')
    await go(p, f.demo.website.id)
    await expect.poll(() => bar(p).count()).toBe(0)
    await go(p, th.id)
    await expect.poll(() => said(p)).toBe(words)
    expect(await kept(p)).toEqual([JSON.stringify({ id: asked.id, ping: false })])
    await go(p, f.demo.website.id)
    await p.reload()
    await f.go(p, `#/c/${th.id}`)
    await expect.poll(() => said(p)).toBe(words)
    expect(await p.locator(`#m-${asked.id}`).count()).toBe(0)
    expect(await p.locator('.composer textarea').inputValue()).toBe('the round one')
    await p.locator('.composer textarea').press('Enter')
    await expect.poll(() => posts.length).toBe(1)
    expect(posts[0]).toMatchObject({ content: 'the round one', message_reference: { message_id: asked.id }, allowed_mentions: { replied_user: false } })
    await expect.poll(() => bar(p).count()).toBe(0)
    expect(await kept(p)).toEqual([])
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('nothing is left to answer once the message is deleted, seen or not', async () => {
  const th = await f.demo.kimaki.threads.create({ name: 'Gone reply' })
  const rows = [await th.send('one'), await th.send('two'), await th.send('three')]
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${th.id}`)
    await reply(p, rows[0]!.id)
    await rows[0]!.delete()
    await expect.poll(() => bar(p).count()).toBe(0)
    // Deleted while he is in another chat.
    await reply(p, rows[1]!.id)
    await go(p, f.demo.website.id)
    await expect.poll(() => bar(p).count()).toBe(0)
    await rows[1]!.delete()
    await expect.poll(() => kept(p)).toEqual([])
    await go(p, th.id)
    await p.locator(`#m-${rows[2]!.id}`).waitFor()
    expect(await bar(p).count()).toBe(0)
    // Deleted while the app is not open.
    await reply(p, rows[2]!.id)
    await p.goto('about:blank')
    await rows[2]!.delete()
    await f.go(p, `#/c/${th.id}`)
    await expect.poll(() => kept(p)).toEqual([])
    expect(await bar(p).count()).toBe(0)
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('phone: a reply met again does not open the keyboard', async () => {
  const th = await f.demo.kimaki.threads.create({ name: 'Quiet reply' })
  const asked = await th.send('Which logo?')
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${th.id}`)
    await p.evaluate(([id]) => {
      const owner = localStorage.getItem('input:active')
      localStorage.setItem(`reply:${owner}:${id![0]}`, JSON.stringify({ id: id![1], ping: true }))
    }, [[th.id, asked.id]])
    await p.reload()
    await bar(p).waitFor()
    expect(await p.evaluate(() => document.activeElement?.tagName)).not.toBe('TEXTAREA')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a reply that is scheduled is kept as one, also where its cancelling is undone, and the bar goes with the words', async () => {
  const th = await f.demo.kimaki.threads.create({ name: 'Later reply' })
  const asked = await th.send('Which logo?')
  const p = await f.page('desktop')
  const plans = () => p.evaluate(async (id) => ((await (await fetch('/client/schedules')).json()).schedules as Array<Record<string, unknown>>).filter((s) => s['channel_id'] === id && s['status'] === 'pending').map((s) => [s['content'], s['message_id'], s['ping']]), th.id)
  try {
    await f.go(p, `#/c/${th.id}`)
    await reply(p, asked.id)
    await bar(p).getByRole('button', { name: '@ ON' }).click()
    await p.locator('.composer textarea').fill('the round one')
    await p.getByRole('button', { name: 'Add to message' }).click()
    await p.getByRole('menuitem', { name: 'Schedule message' }).click()
    await p.getByRole('menuitem', { name: /In 1 hour/ }).click()
    const kept = [['the round one', asked.id, false]]
    await expect.poll(plans).toEqual(kept)
    await expect.poll(() => bar(p).count()).toBe(0)
    expect(await p.locator('.composer textarea').inputValue()).toBe('')
    await p.getByRole('button', { name: /1 scheduled/i }).or(p.locator('.scheduled-link')).first().click()
    await p.getByRole('button', { name: 'Cancel scheduled message' }).first().click()
    await expect.poll(plans).toEqual([])
    await p.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(plans).toEqual(kept)
  } finally { await p.context().close() }
}, 60_000)
