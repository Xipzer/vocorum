// The guard must not re-send the old receipt after its restored tile changes.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, saidRuns, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const photo = { name: 'note.png', mimeType: 'image/png', buffer: fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png')) }
type Post = { content: string; nonce: string; attachmentIds: string[]; message_reference: { message_id: string }; delivery: string; secret_ok?: boolean }

for (const change of [
  'remove', 'edit', 'replace', 'remove during staging', 'edit during staging', 'reply during staging', 'unchanged',
  'words replaced', 'words cleared', 'words without photo', 'words restored', 'words composing', 'words during staging',
] as const) {
  test.skipIf(!behaviour)(`restored photo at Send anyway: ${change}`, async () => {
    const staging = change.endsWith('during staging')
    const p = await f.page('desktop', { theme: staging ? 'dark' : 'vocorum' })
    try {
      const id = f.demo.thread.id
      const posts: Post[] = []
      await rewriteState(p, s => ({ ...s, features: ['delivery', 'message-nonce'] }))
      let busy!: () => void
      const saysRun = await saidRuns(p)
      await p.routeWebSocket('**/client/events', ws => {
        ws.send(JSON.stringify({ t: 'HELLO', s: 0, d: {} }))
        busy = () => ws.send(JSON.stringify({ t: 'SESSION_STATE', s: 1, d: saysRun({ id, state: 'busy', sendChoice: true, runStartedAt: Date.now() }) }))
      })
      await p.route(`**/client/channels/${id}/messages`, async route => {
        if (route.request().method() !== 'POST') return route.fallback()
        const body: Post = route.request().postDataJSON()
        posts.push(body)
        if (posts.length === 1) return route.fulfill({ status: 409, json: { error: 'Held', reason: 'looks_secret', spans: [{ kind: 'test', start: 0, end: 4 }] } })
        const { delivery, ...local } = body
        await route.fulfill({ response: await route.fetch({ postData: JSON.stringify(local) }) })
      })
      await f.go(p, `#/c/${id}`)
      const box = p.locator('.composer textarea').first()
      const tile = p.locator('.composer-box .upload-tile')
      const pick = () => p.locator('.composer > input[type=file]').setInputFiles(photo)
      const reply = async (index: number) => {
        const row = p.locator('.message[id]').nth(index)
        await row.focus(); await p.keyboard.press('r')
        await p.getByRole('button', { name: 'Cancel reply' }).waitFor()
        return (await row.getAttribute('id'))!.slice(2)
      }
      const target = await reply(0)
      const caption = `Note: ${change}`
      await box.fill(caption)
      const attached = change !== 'words without photo'
      if (attached) await pick()
      busy()
      await p.locator('.status-line .working-for').waitFor({ timeout: 2500 })
      await box.press('Alt+Enter')
      const resend = p.getByRole('button', { name: 'Send anyway' })
      await resend.waitFor({ timeout: 3000 })
      if (attached) await tile.waitFor()
      expect(posts).toHaveLength(1)
      expect(posts[0]).toMatchObject({ content: caption, delivery: 'queue', message_reference: { message_id: target } })
      expect(posts[0]!.attachmentIds ?? []).toHaveLength(attached ? 1 : 0)
      expect(await box.inputValue()).toBe(caption)
      if (staging) {
        // Hold only the second send's staging completion, not the draft writes.
        await p.evaluate(() => {
          const put = IDBObjectStore.prototype.put
          IDBObjectStore.prototype.put = function (value, key) {
            if (this.name === 'files' && value?.key?.startsWith('send:')) {
              IDBObjectStore.prototype.put = put
              const tx = this.transaction, complete = tx.oncomplete!
              tx.oncomplete = e => { Object.assign(window, { resumeGuard: () => complete.call(tx, e) }) }
            }
            return put.call(this, value, key)
          }
        })
        await resend.click()
        await p.waitForFunction(() => 'resumeGuard' in window)
      }
      if (change.startsWith('words')) {
        const next = change === 'words cleared' ? '' : 'Different draft'
        if (change === 'words composing') await box.dispatchEvent('compositionstart')
        else await box.fill(next)
        if (change === 'words restored') await box.fill(caption)
        if (staging) await p.evaluate(() => (window as unknown as { resumeGuard: () => void }).resumeGuard())
        else if (await resend.isVisible()) await resend.click()
        await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
        expect(await resend.count()).toBe(0)
        expect(posts).toHaveLength(1)
        expect(await tile.count()).toBe(attached ? 1 : 0)
        expect(await box.inputValue()).toBe(change === 'words restored' || change === 'words composing' ? caption : next)
        return
      }
      if (change.startsWith('remove') || change === 'replace') {
        await tile.getByRole('button', { name: /Remove/i }).click({ timeout: 2000 })
        await tile.waitFor({ state: 'detached' })
        if (change === 'replace') { await pick(); await tile.waitFor() }
      } else if (change.startsWith('edit')) {
        await p.getByRole('button', { name: 'Modify Attachment' }).click()
        await p.getByPlaceholder('Add a description').fill('Revised description')
        await p.locator('.upload-editor').getByRole('button', { name: 'Save', exact: true }).click()
      } else if (change.startsWith('reply')) await reply(1)
      if (staging) await p.evaluate(() => (window as unknown as { resumeGuard: () => void }).resumeGuard())
      else await resend.click()
      if (change === 'unchanged') {
        await expect.poll(() => posts.length).toBe(2)
        expect(posts[1]).toMatchObject({ content: caption, secret_ok: true, delivery: 'queue', attachmentIds: posts[0]!.attachmentIds, message_reference: { message_id: target } })
        expect(posts[1]!.nonce).not.toBe(posts[0]!.nonce)
        expect(await tile.count()).toBe(0)
        expect(await box.inputValue()).toBe('')
      } else {
        await expect.poll(async () => posts.length > 1 || !!await p.getByText(/changed.*send again/i).count(), { timeout: 2500 }).toBe(true)
        expect(posts).toHaveLength(1)
        expect(await box.inputValue()).toBe(caption)
        expect(await tile.count()).toBe(change.startsWith('remove') ? 0 : 1)
        if (change.startsWith('reply')) expect(await p.getByRole('button', { name: 'Cancel reply' }).count()).toBe(1)
      }
    } finally { await p.unrouteAll({ behavior: 'wait' }); await p.context().close() }
  }, 25_000)
}

test.skipIf(!behaviour)('Send pressed again in another way while he is asked about a key: Send anyway goes the way he pressed last', async () => {
  const id = f.demo.thread.id, posts: { content: string; delivery?: string }[] = []
  const p = await f.page('desktop')
  try {
    await rewriteState(p, s => ({ ...s, features: ['delivery', 'message-nonce'] }))
    let events!: (data: string) => void, s = 0
    await p.routeWebSocket('**/client/events', ws => {
      ws.send(JSON.stringify({ t: 'HELLO', s: 0, d: {} }))
      events = (data) => ws.send(data)
    })
    await p.route(`**/client/channels/${id}/messages`, async route => {
      if (route.request().method() !== 'POST') return route.fallback()
      const { delivery, ...local } = route.request().postDataJSON()
      posts.push({ content: local.content, delivery })
      await route.fulfill({ response: await route.fetch({ postData: JSON.stringify(local) }) })
    })
    await f.go(p, `#/c/${id}`)
    const box = p.locator('.composer textarea').first(), words = `TIDE_TOKEN=${'a1B2c3D4e5'.repeat(3)}`
    // The state the page fetches meanwhile knows of no run: it is told again until it shows.
    const working = () => expect.poll(async () => {
      events(JSON.stringify({ t: 'SESSION_STATE', s: ++s, d: { id, state: 'busy', sendChoice: true, runStartedAt: Date.now() } }))
      return p.locator('.status-line .working-for').count()
    }).toBe(1)
    await box.fill(words)
    await working()
    await box.press('Enter')
    await p.locator('.secret-bar').waitFor()
    await working()
    await box.press('Alt+Enter')
    await working()
    await p.getByRole('button', { name: 'Send anyway' }).click()
    await expect.poll(() => posts).toEqual([{ content: words, delivery: 'queue' }])
  } finally { await p.context().close() }
}, 60_000)
