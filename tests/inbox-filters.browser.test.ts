// Inbox Mentions filters say what they hide: a server chosen in the grouped view that is no longer
// offered stops limiting the list, and a filter that hides every mention says so.
import { expect, test } from 'vitest'
import { MENTIONS_AT_MOST } from '../src/mention-limit.ts'
import { engine, ready, startFold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'
import { rewriteState } from './helpers.ts'

test.skipIf(!ready)('a chosen place that goes away stops limiting the grouped list', async () => {
  const f = await startFold()
  try {
    await f.demo.website.send(`<@${f.owner}> Tray count ready`)
    const p = await f.page('desktop', { mentionsDensity: 'all' })
    // WebKit's socket to the test hub goes through the paired route, so hub events reach the page.
    if (engine === 'webkit') await pairedEvents(f, p)
    let gone = false
    await rewriteState(p, s => gone ? { ...s, private_channels: undefined } : { ...s, private_channels: s.private_channels ?? [] })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.evaluate(() => { location.hash = '#/inbox' })
    const panel = p.locator('.inbox-panel')
    await panel.getByText('Tray count ready').waitFor()
    await panel.getByRole('button', { name: /All Servers/ }).click()
    await p.getByRole('menuitemradio', { name: 'Direct messages' }).click()
    await expect.poll(() => panel.getByText('Tray count ready').count()).toBe(0)
    gone = true
    const read = p.waitForResponse('**/client/state')
    f.hub.events.send('ACCESS_CHANGED', {})
    await read
    await panel.getByText('Tray count ready').waitFor()
    // A read that brings the place back (it was only missing for a moment) limits the list again, as chosen.
    gone = false
    const again = p.waitForResponse('**/client/state')
    f.hub.events.send('ACCESS_CHANGED', {})
    await again
    await panel.getByRole('button', { name: /Direct Messages/ }).waitFor()
    await expect.poll(() => panel.getByText('Tray count ready').count()).toBe(0)
  } finally { await f.stop() }
}, 40_000)

test.skipIf(!ready)('a filter that hides every mention says so', async () => {
  const f = await startFold()
  try {
    await f.demo.website.send(`<@${f.owner}> Kitchen closes early`)
    const p = await f.page('desktop', { mentionsDensity: 'all' })
    // Only a broadcast: as the hub lists an @everyone post.
    await p.route('**/client/inbox', async route => {
      const { mentions } = await (await route.fetch()).json()
      await route.fulfill({ json: { mentions: mentions.map((m: { message: object }) => ({ ...m, message: { ...m.message, content: 'Kitchen closes early', mentions: [], mention_everyone: true } })) } })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.keyboard.press('Control+i')
    const panel = p.locator('.inbox-panel')
    await panel.getByRole('tab', { name: /^Mentions/ }).click()
    await panel.getByText('Kitchen closes early').waitFor()
    await panel.getByRole('button', { name: 'Filter mentions' }).click()
    await p.getByRole('menuitemcheckbox').filter({ hasText: 'Include @everyone' }).click()
    await panel.getByText('No mentions match your filters').waitFor()
  } finally { await f.stop() }
}, 40_000)

test.skipIf(!ready)('as many mentions as the Inbox is given at most are counted as that many or more', async () => {
  const f = await startFold()
  try {
    await f.demo.website.send(`<@${f.owner}> Kitchen closes early`)
    const p = await f.page('desktop', { mentionsDensity: 'all' })
    let given = MENTIONS_AT_MOST
    await p.route('**/client/inbox', async route => {
      const { mentions } = await (await route.fetch()).json(), one = mentions[0]
      await route.fulfill({ json: { ...(given === MENTIONS_AT_MOST && { next: one.message.id }), mentions: Array.from({ length: given }, (_, i) => ({ ...one, message: { ...one.message, id: String(BigInt(one.message.id) - BigInt(i)) } })) } })
    })
    // The older ones are on their way.
    await p.route('**/client/inbox?before=*', () => {})
    const counted = async (words: string) => {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.keyboard.press('Control+i')
      await p.locator('.inbox-panel').getByRole('tab', { name: /^For you/ }).click()
      await expect.poll(() => p.locator('.inbox-panel .db-list-head', { hasText: 'Mentions' }).textContent()).toBe(words)
    }
    await counted(`Mentions ${MENTIONS_AT_MOST}+`)
    given = 3
    await p.reload()
    await counted('Mentions 3')
  } finally { await f.stop() }
}, 60_000)
