import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import path from 'node:path'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, long: string, source: string, response: string
const shots = process.env['REPLY_SHOTS']
const draft = 'Continue this draft\n  with its spaces'
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const t = await f.demo.website.threads.create({ name: 'Reply archive' })
  long = t.id
  source = (await t.send('Original beyond the newest page')).id
  for (let i = 0; i < 55; i++) await t.send(`Entry ${i}\nAnother line\nLast line`)
  response = (await t.send({ content:'Reply at the end', reply:{ messageReference:source } })).id
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

for (const theme of shots ? ['vocorum','dark'] : ['vocorum']) for (const size of shots ? ['desktop','phone'] as const : ['desktop'] as const) {
  const label = `${theme} ${size}`
  const page = () => f.page(size, { theme }, { ios:size === 'phone' })
  const shot = async (p: Page, name: string) => {
    if (shots) await p.screenshot({ path:path.join(shots, `${name}-${theme}-${size}.png`) })
  }
  const settle = (p: Page) => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  test.skipIf(!behaviour)(`a denied older page is not deletion; after reload an accessible reply finds its target (${label})`, async () => {
    const p = await page()
    let deny = true, requests = 0
    try {
      await p.route(`**/channels/${long}/messages?*`, r => {
        if (!new URL(r.request().url()).searchParams.has('before')) return r.continue()
        requests++
        return deny ? r.fulfill({ status:403, json:{ error:'No history access' } }) : r.continue()
      })
      await f.go(p, `#/c/${long}`)
      const box = p.locator('.composer textarea').first(), row = p.locator(`#m-${response}`)
      const link = row.locator('.reply-preview')
      await link.waitFor()
      await box.fill(draft); await box.blur(); await settle(p)
      // Above the foot of the list: a notice over the box is given its room there, and the list goes up with it.
      const above = () => row.evaluate(el => el.closest('.chat-history')!.getBoundingClientRect().bottom - el.getBoundingClientRect().top), y = await above()
      expect(await p.locator(`#m-${source}`).count()).toBe(0)
      expect(await link.innerText()).not.toMatch(/deleted/i)
      await link.click()
      await expect.poll(() => requests).toBe(1)
      await p.getByText(/Could not load that message|access to (this|that|the original) message/i).first().waitFor()
      await settle(p); await shot(p,'denied')
      expect.soft(await p.locator('body').innerText()).toMatch(/access to (this|that|the original) message/i)
      expect(await link.innerText()).not.toMatch(/deleted/i)
      await expect.poll(async () => Math.abs(await above() - y)).toBeLessThan(1)
      expect(await box.inputValue()).toBe(draft)
      await p.reload(); await link.waitFor(); await settle(p)
      expect(await box.inputValue()).toBe(draft)
      expect(await link.innerText()).not.toMatch(/deleted/i)
      deny = false
      await link.click()
      const original = p.locator(`#m-${source}`)
      await original.waitFor()
      await expect.poll(() => original.evaluate(el => {
        const r = el.getBoundingClientRect(), pane = el.closest('.chat-history')!.getBoundingClientRect()
        return r.top >= pane.top - 1 && r.bottom <= pane.bottom + 1
      })).toBe(true)
      expect(await link.innerText()).toContain('Original beyond the newest page')
      expect(requests).toBe(2)
      expect(await box.inputValue()).toBe(draft)
      await shot(p,'reachable')
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`only a confirmed deletion retires a reply target across reload (${label})`, async () => {
    const t = await f.demo.website.threads.create({ name:'Delete the original' })
    const original = await t.send('Words to remove')
    const reply = await t.send({ content:'Reply survives', reply:{ messageReference:original.id } })
    const p = await page()
    try {
      await f.go(p, `#/c/${t.id}`)
      const row = p.locator(`#m-${reply.id}`), preview = row.locator('.reply-preview')
      const box = p.locator('.composer textarea').first()
      await expect.poll(() => preview.innerText()).toContain('Words to remove')
      await box.fill(draft); await box.blur()
      const stamp = await row.locator('.message-time').getAttribute('title')
      await original.delete()
      await p.locator(`#m-${original.id}`).waitFor({ state:'detached' })
      for (const step of ['live','reload']) {
        if (step === 'reload') { await p.reload(); await row.waitFor() }
        await settle(p); await shot(p,`deleted-${step}`)
        // Waited for, not read once: until the lookup of the original has answered the preview says
        // "Click to see the original message", and a read at that moment took those words for the end.
        // Trimmed: WebKit ends the preview's text with a line break at the desktop width.
        await expect.poll(async () => (await preview.innerText()).trim()).toBe('Original message was deleted')
        expect(await row.innerText()).toContain('Reply survives')
        expect(await row.innerText()).not.toContain('Words to remove')
        expect(await row.locator('.message-time').getAttribute('title')).toBe(stamp)
        expect(await box.inputValue()).toBe(draft)
      }
      const next = await page()
      try {
        await f.go(next, `#/c/${t.id}`)
        const unobserved = next.locator(`#m-${reply.id} .reply-preview`)
        await unobserved.waitFor(); await shot(next,'unknown')
        await expect.poll(async () => (await unobserved.innerText()).trim()).toBe('Original message unavailable')
      } finally { await next.context().close() }
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`context commands keep their actor, target and name without pretending to be slash commands (${label})`, async () => {
    const t = await f.demo.website.threads.create({ name:'Command result' })
    const target = await t.send('Selected message')
    const rows = [] as string[]
    for (const text of ['Inspected','User result','Legacy result','No details','Slash result']) rows.push((await t.send(text)).id)
    const actor = { id:'917', username:'Selected actor' }
    const meta = (name: string, command_type: number) => ({ type:2, id:`60${command_type}`, user:actor, command_type, name })
    const fixtures = [
      { type:23, interaction_metadata:meta('Inspect message',3), message_reference:{ channel_id:t.id, message_id:target.id } },
      { type:23, interaction_metadata:meta('Show profile',2) },
      { type:23, interaction:{ id:'604', name:'Archive details', type:2, user:actor } },
      { type:23 },
      { type:20, interaction_metadata:meta('report',1) },
    ]
    const p = await page()
    try {
      await p.route(`**/channels/${t.id}/messages?*`, async r => {
        const data = await (await r.fetch()).json()
        for (const m of data.messages) if (rows.includes(m.id)) Object.assign(m, fixtures[rows.indexOf(m.id)])
        await r.fulfill({ json:data })
      })
      await f.go(p, `#/c/${t.id}`)
      const row = (n: number) => p.locator(`#m-${rows[n]}`)
      const box = p.locator('.composer textarea').first()
      await box.fill(draft); await box.blur()
      for (const step of ['live','reload']) {
        if (step === 'reload') await p.reload()
        await row(4).locator('.used-command').waitFor(); await settle(p)
        await shot(p,`commands-${step}`)
        for (const [i,name] of ['Inspect message','Show profile','Archive details'].entries()) {
          expect.soft(await row(i).innerText()).toContain('Selected actor')
          expect.soft(await row(i).locator('.used-command').allTextContents()).toEqual([name])
          expect.soft(await row(i).locator('.used-command[title^="/"]').count()).toBe(0)
        }
        expect(await row(0).innerText()).toContain('Selected message')
        expect(await row(0).innerText()).toContain('Inspected')
        expect.soft(await row(3).innerText()).toContain('Context menu command')
        expect(await row(3).innerText()).toContain('No details')
        expect(await row(4).locator('.used-command').getAttribute('title')).toBe('/report')
        expect(await box.inputValue()).toBe(draft)
      }
    } finally { await p.context().close() }
  })
}
