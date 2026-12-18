// The same saved text and attachments as the composer, without a preview of
// either in the list. Switching chats and clearing one draft leave the rest.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, shots, stage, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold, dm: string
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const owner = await pairedDevice(f.hub, 'draft-window')
  const invite = await owner.json(`/client/guilds/${f.hub.options.config.guildId}/invites`, { method: 'POST', json: { username: 'robin' } })
  dm = (await owner.json('/client/dms', { method: 'POST', json: { user_id: invite.user.id } })).id
  await owner.json(`/client/channels/${dm}/messages`, { method: 'POST', json: { content: 'Morning tide' } })
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const attach = async (p: Page, name: string) => {
  await p.locator('.composer input[type=file]').first().setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from('Low tide') })
  await p.locator('.upload-tile:not(.busy)', { hasText: name }).waitFor()
}

test.skipIf(!ready)('open lists follow a file-only draft added, removed and sent in another tab', async () => {
  const room = f.demo.website.id
  const marker = `.sidebar [data-nav="${room}"] [aria-label="Draft"]`
  for (const theme of stage ? ['vocorum', 'dark'] : ['dark']) {
    const p = await f.page('desktop', { theme })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const draft = p.locator('.composer textarea').first()
      await draft.fill('Keep these notes here')
      const other = await p.context().newPage()
      await f.go(other, `#/c/${room}`)
      await attach(other, 'forecast.txt')
      // A tab opened after the save already sees the file. The first tab
      // must see it too, then both lists must lose it on removal.
      const later = await p.context().newPage()
      await f.go(later, `#/c/${f.demo.kimaki.id}`)
      await later.locator(marker).waitFor()
      await p.locator(marker).waitFor()
      if (stage) await p.locator('.sidebar').first().screenshot({ path: `${shots}/${stage}-added-${theme}.png` })
      await other.getByRole('button', { name: 'Remove Attachment' }).click()
      await other.locator('.upload-tile').waitFor({ state: 'detached' })
      await later.locator(marker).waitFor({ state: 'detached' })
      await p.locator(marker).waitFor({ state: 'detached' })
      if (stage) await later.locator('.sidebar').first().screenshot({ path: `${shots}/${stage}-removed-${theme}.png` })
      await attach(other, 'tides.txt')
      await p.locator(marker).waitFor()
      await later.locator(marker).waitFor()
      const editor = other.locator('.composer textarea').first()
      expect(await editor.inputValue()).toBe('')
      const sent = other.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(`/client/channels/${room}/messages`))
      await editor.press('Enter')
      const response = await sent
      expect(await response.json()).toMatchObject({ content: '', attachments: [{ filename: 'tides.txt' }] })
      await p.locator(marker).waitFor({ state: 'detached' })
      await later.locator(marker).waitFor({ state: 'detached' })
      if (stage) await p.locator('.sidebar').first().screenshot({ path: `${shots}/${stage}-sent-${theme}.png` })
      expect(await draft.inputValue()).toBe('Keep these notes here')
    } finally { await p.context().close() }
  }
}, 90_000)

for (const theme of ['vocorum', 'dark']) test.skipIf(!ready)(`another window clearing its file cannot hide a locally unsaved attachment: ${theme}`, async () => {
  const room = f.demo.website.id
  const marker = `.sidebar [data-nav="${room}"] [aria-label="Draft"]`
  const p = await f.page('desktop', { theme })
  try {
    const other = await p.context().newPage()
    await f.go(p, `#/c/${room}`)
    await f.go(other, `#/c/${room}`)
    await attach(other, 'remote.txt')
    await p.locator(marker).waitFor()
    // A full device leaves this window's addition in memory. Only the
    // other window's copy is on disk and its owner can still remove it.
    await p.evaluate(key => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (value, id) {
        const request = put.call(this, value, id)
        if (this.name === 'files' && value.key === key) this.transaction.abort()
        return request
      }
      const changes = new BroadcastChannel('vocorum-file-drafts')
      changes.onmessage = ({ data }) => {
        if (data.key !== key || data.present) return
        changes.close()
        IDBObjectStore.prototype.put = put
        document.documentElement.dataset.cleared = 'yes'
      }
    }, await p.evaluate(id => `draft:${localStorage.getItem('input:active')}:${id}`, room))
    await attach(p, 'local.txt')
    const warning = p.getByText(/Not yet saved. Keep this window open/)
    await warning.waitFor()
    await other.getByRole('button', { name: 'Remove Attachment' }).click()
    await p.locator('html[data-cleared]').waitFor()
    await p.getByRole('button', { name: 'Remove Attachment' }).click({ trial: true })
    if (stage) await p.screenshot({ path: `${shots}/${stage}-unsaved-${theme}.png` })
    expect(await warning.isVisible()).toBe(true)
    expect(await p.locator(marker).count()).toBe(1)
    expect(await other.locator(marker).count()).toBe(0)
    // Saving an edit releases the local override. A later remote clear
    // should once again reach the first window.
    await p.getByRole('button', { name: 'Modify Attachment' }).click()
    await p.getByPlaceholder('Add a description').fill('Safe to save again')
    await p.getByRole('button', { name: 'Save', exact: true }).click()
    await warning.waitFor({ state: 'detached' })
    await other.locator(marker).waitFor()
    await other.reload()
    await other.getByRole('button', { name: 'Remove Attachment' }).click()
    await p.locator(marker).waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a late list of draft keys cannot bring back a file removed in another tab', async () => {
  const room = f.demo.website.id
  const marker = `.sidebar [data-nav="${room}"] [aria-label="Draft"]`
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${room}`)
    await attach(p, 'forecast.txt')
    const later = await p.context().newPage()
    await later.addInitScript(key => {
      // Hold the read result, not the transaction: the other tab can commit
      // a removal before the list hears about the older snapshot.
      const keys = IDBObjectStore.prototype.getAllKeys
      IDBObjectStore.prototype.getAllKeys = function (...args) {
        const request = keys.apply(this, args)
        if (this.name === 'files') request.addEventListener('success', event => {
          if (!request.result.includes(key)) return
          event.stopImmediatePropagation()
          document.documentElement.dataset.held = 'yes'
          const changes = new BroadcastChannel('vocorum-file-drafts')
          changes.onmessage = ({ data }) => {
            if (data.key !== key || data.present) return
            changes.close()
            request.dispatchEvent(new Event('success'))
            document.documentElement.dataset.released = 'yes'
          }
        }, { once: true })
        return request
      }
    }, await p.evaluate(id => `draft:${localStorage.getItem('input:active')}:${id}`, room))
    await f.go(later, `#/c/${f.demo.kimaki.id}`)
    await later.locator('html[data-held]').waitFor()
    await p.getByRole('button', { name: 'Remove Attachment' }).click()
    await later.locator('html[data-released]').waitFor()
    await later.locator(`.sidebar [data-nav="${room}"]`).click({ trial: true })
    expect(await later.locator(marker).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready || stage !== null)('another tab can finish a draft without disturbing the message being typed here', async () => {
  const p = await f.page('desktop')
  try {
    const other = await p.context().newPage()
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const draft = p.locator('.composer textarea').first()
    await draft.fill('Still writing here')
    const mark = p.locator(`.sidebar [data-nav="${f.demo.website.id}"] [aria-label="Draft"]`)
    await f.go(other, `#/c/${f.demo.website.id}`)
    const box = other.locator('.composer textarea').first()
    await box.fill('Publish the tide table')
    await mark.waitFor()
    await box.press('Enter')
    await other.locator('.message', { hasText: 'Publish the tide table' }).first().waitFor()
    await mark.waitFor({ state: 'detached' })
    expect(await draft.inputValue()).toBe('Still writing here')
  } finally { await p.context().close() }
}, 90_000)

for (const [name, size, flags] of [
  ['desktop', { width: 1600, height: 1000 }, { windows: true }],
  ['phone', 'phone', { touch: true }], ['phone-app', 'phone', { touch: true, ios: true }],
  ['tablet', { width: 1376, height: 1032 }, { touch: true }], ['tablet-app', { width: 1376, height: 1032 }, { touch: true, ios: true }],
] as const) test.skipIf(!ready)(`${name}: text and file-only drafts in channels, threads and direct messages`, async () => {
  for (const theme of stage ? ['vocorum', 'dark'] : ['dark']) {
    const p = await f.page(size, { theme }, flags)
    const room = f.demo.kimaki.id, thread = f.demo.thread.id
    const row = (id: string) => p.locator(`.sidebar .channel[data-nav="${id}"]`).first()
    const marked = (id: string) => row(id).locator('[aria-label="Draft"]').count()
    const box = p.locator('.composer textarea').first()
    const showList = async () => {
      if (size !== 'phone') return
      await p.getByRole('button', { name: 'Channels', exact: true }).first().tap()
      await p.locator('.sidebar.open').waitFor()
    }
    try {
      await f.go(p, `#/c/${room}`)
      await box.fill('Notes for Monday')
      await expect.poll(() => p.evaluate(id => localStorage.getItem(`draft:${localStorage.getItem('input:active')}:${id}`), room)).toBe('Notes for Monday')
      await showList()
      await row(thread).click()
      await expect.poll(() => box.inputValue()).toBe('')
      await p.locator('.composer input[type=file]').first().setInputFiles({ name: 'harbour.txt', mimeType: 'text/plain', buffer: Buffer.from('Local notes') })
      await p.locator(':is(.upload-tile, .upload-thumb):not(.busy)').first().waitFor()
      await showList()
      await row(thread).waitFor()
      await row(room).waitFor()
      if (stage) await p.locator('.sidebar').first().screenshot({ path: `${shots}/${stage}-channels-${name}-${theme}.png` })
      if (stage !== 'before') {
        await expect.poll(() => marked(room)).toBe(1)
        await expect.poll(() => marked(thread)).toBe(1)
        expect(await marked(f.demo.website.id)).toBe(0)
        expect(await row(room).innerText()).not.toContain('Notes for Monday')
        expect(await row(thread).innerText()).not.toContain('harbour.txt')
      }
      await p.getByRole('button', { name: 'Direct messages', exact: true }).first().click()
      await row(dm).click()
      await p.locator('.message', { hasText: 'Morning tide' }).first().waitFor()
      await box.fill('Continue the conversation')
      await showList()
      await row(dm).waitFor()
      if (stage) await p.locator('.sidebar').first().screenshot({ path: `${shots}/${stage}-dm-${name}-${theme}.png` })
      if (stage === 'before') continue
      await expect.poll(() => marked(dm)).toBe(1)
      // Cold start in a different chat: the file mark should not require
      // opening its thread (or re-uploading the attachment).
      await f.go(p, `#/c/${room}`)
      await p.reload()
      await expect.poll(() => box.inputValue()).toBe('Notes for Monday')
      await showList()
      await row(thread).waitFor()
      await expect.poll(() => marked(thread)).toBe(1)
      await row(room).click()
      await box.fill('')
      await expect.poll(() => marked(room)).toBe(0)
      expect(await marked(thread)).toBe(1)
      await showList()
      await row(thread).click()
      await p.getByRole('button', { name: /^Remove (Attachment|harbour\.txt)$/ }).first().click()
      await expect.poll(() => marked(thread)).toBe(0)
    } finally { await p.context().close() }
  }
}, 90_000)
