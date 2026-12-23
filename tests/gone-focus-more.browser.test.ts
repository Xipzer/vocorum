// The rest of the gone-focus surfaces: a saved row in the Inbox, a forum's tags in its settings, a new
// post's moderated tag, and a share's attachments. Each, gone while it holds the keyboard, gives the
// focus to its list or to the form around it (live-rows.ts); never to the next item's control (a key
// still down would press that one too) and never to the page.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { forumWith, goneBy, sharedFiles } from './gone-focus-kit.ts'
import { wholeState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const desktop = () => f.page('desktop', { theme: 'dark' })

test.skipIf(!ready)("the Inbox's bookmarks: one removed by the keyboard gives the focus to the list, not to the next bookmark", async () => {
  const p = await desktop()
  const channel = { id: f.demo.website.id, name: 'website' }
  const saved = (id: string, content: string) => ({ channel, saved_at: new Date().toISOString(), message: { id, channel_id: channel.id, content, author: { id: f.owner, username: 'Sample' }, timestamp: new Date().toISOString() } })
  let bookmarks = [saved('871', 'First save'), saved('872', 'Second save'), saved('873', 'Third save')]
  try {
    await p.route('**/client/bookmarks', (r) => r.fulfill({ json: { bookmarks } }))
    await p.route('**/client/bookmarks/*/*', async (r) => {
      const message = new URL(r.request().url()).pathname.split('/').pop()
      bookmarks = bookmarks.filter((b) => b.message.id !== message)
      await r.fulfill({ status: 204 })
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.inbox-button').first().click()
    const panel = p.locator('.inbox-panel')
    await panel.getByRole('tab', { name: 'Bookmarks' }).click()
    const rows = panel.locator('.reminder-row')
    await expect.poll(() => rows.count()).toBe(3)
    const remove = (text: string) => rows.filter({ hasText: text }).getByRole('button', { name: 'Remove bookmark' })
    expect(await goneBy(p, remove('Second save'), rows, 2)).toBe('list panel-body')
    expect(await goneBy(p, remove('Third save'), rows, 1)).toBe('list panel-body')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)("a forum's settings: a tag removed by the keyboard gives the focus to the tags", async () => {
  const p = await desktop()
  try {
    const forum = await forumWith(f, 'ideas', ['alpha', 'beta'])
    await f.go(p, `#/c/${forum.id}`)
    await p.locator(`[data-nav="${forum.id}"]`).hover()
    await p.locator(`[data-nav="${forum.id}"] .row-gear`).click()
    const dialog = p.getByRole('dialog', { name: 'Channel settings' })
    const rows = dialog.locator('.forum-tag-row', { has: p.getByRole('textbox', { name: 'Tag name', exact: true }) })
    await expect.poll(() => rows.count()).toBe(2)
    expect(await goneBy(p, dialog.getByRole('button', { name: 'Remove alpha' }), rows, 1)).toBe('list forum-tag-editor')
    expect(await goneBy(p, dialog.getByRole('button', { name: 'Remove beta' }), rows, 0)).toBe('list forum-tag-editor')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)("a new post: a tag that became moderators' only, removed by the keyboard, gives the focus to the form", async () => {
  const p = await desktop()
  const { id, guildId } = f.demo.website
  const send = '3072', manage = String((1n << 34n) | 3072n)
  let grant = manage, version = 0
  try {
    await p.route('**/client/state', async (route) => {
      const response = await wholeState(route), state = await response.json()
      if (!state.channels || !state.me) return route.fulfill({ response })
      const channel = state.channels.find((c: { id: string }) => c.id === id)
      Object.assign(channel, { type: 15, name: `Forum ${version}`, permissions: grant, available_tags: [{ id: '301', name: 'Ideas', moderated: true }, { id: '302', name: 'Docs', moderated: false }] })
      await route.fulfill({ response, json: state })
    })
    await p.route('**/client/channels/*/threads', (r) => r.fulfill({ json: [] }))
    await f.go(p, `#/c/${id}`)
    await p.getByRole('button', { name: 'New post' }).click()
    const form = p.locator('.forum-new')
    await form.getByRole('button', { name: 'Ideas', exact: true }).click()
    // He picked it as a moderator; then Manage Threads is taken away, and the tag stays picked until he removes it.
    grant = send; version++
    f.hub.events.send('ACCESS_CHANGED', { guild_id: guildId })
    await f.hub.events.flush()
    await expect.poll(() => p.locator('.forum .title-text').innerText()).toBe(`Forum ${version}`)
    const note = form.getByRole('status').filter({ hasText: 'Only moderators can apply' })
    await note.waitFor()
    expect(await goneBy(p, form.getByRole('button', { name: 'Remove Ideas' }), note, 0)).toBe('list forum-new')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)("Share to…: an attachment removed by the keyboard gives the focus to the attachments, the last one to the message", async () => {
  const p = await desktop()
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await sharedFiles(p, ['alpha.txt', 'beta.txt'])
    await f.go(p, '#/share')
    const files = p.locator('.share-files > li')
    await expect.poll(() => files.count()).toBe(2)
    expect(await goneBy(p, p.getByRole('button', { name: 'Remove alpha.txt' }), files, 1)).toBe('list share-files')
    expect(await goneBy(p, p.getByRole('button', { name: 'Remove beta.txt' }), files, 0)).toBe('list share-message')
  } finally { await p.context().close() }
}, 60_000)
