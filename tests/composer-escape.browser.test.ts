// Separate physical key presses from repeats, and the editable source from
// its rendered body, the copied text and the summary displayed on replies.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, question: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  question = (await f.demo.thread.send('Keep this unread')).id
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const shots = process.env['HUB_SCREENSHOTS']
const settle = (p: Page) => p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
const selection = (field: Locator) => field.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd, el.selectionDirection])
const composition = (field: Locator, type: string) => field.evaluate((el, t) => el.dispatchEvent(new CompositionEvent(t, { bubbles: true })), type)

for (const theme of ['vocorum', 'dark']) {
  const shot = async (p: Page, name: string) => {
    await settle(p)
    if (shots) await p.screenshot({ path: path.join(shots, `${name}-${theme}.png`) })
  }

  for (const complete of [false, true]) test.skipIf(!behaviour)(`one Escape at a time in a split reply after ${complete ? 'accepting' : 'dismissing'} suggestions ${theme}`, async () => {
    const p = await f.page('desktop', { theme })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const main = p.locator('.chat:not(.split) .composer textarea').first()
      await main.fill('Other pane stays')
      await main.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(6, 10, 'backward'))
      await p.locator('.thread-card', { hasText: 'Fix footer on short turns' }).first().click()
      const side = p.locator('.split-panel')
      const row = side.locator(`#m-${question}`)
      const field = side.locator('.composer textarea').first()
      const reply = side.getByRole('button', { name: 'Cancel reply' })
      const choices = side.getByRole('listbox', { name: 'Members' })
      await row.press('Alt+Enter')
      await side.locator('.new-divider').waitFor()
      await row.press('r')
      await reply.waitFor()
      const writes: string[] = []
      p.on('request', r => {
        if (r.method() === 'POST' && /\/messages$/.test(r.url())) writes.push('send')
        if (r.method() === 'PUT' && r.url().endsWith('/client/read') && r.postDataJSON().read?.[f.demo.thread.id]) writes.push('read')
      })
      await field.fill('Keep @')
      await choices.waitFor()
      await composition(field, 'compositionstart')
      await p.keyboard.press('Escape')
      expect(await choices.count()).toBe(1)
      expect(await reply.count()).toBe(1)
      await composition(field, 'compositionend')
      if (complete) {
        await p.keyboard.press('Tab')
        await choices.waitFor({ state: 'detached' })
        expect(await field.inputValue()).toMatch(/^Keep <@\d+> $/)
      } else {
        await p.keyboard.down('Escape')
        await choices.waitFor({ state: 'detached' })
        // The second keydown is a repeat, not a new request to cancel.
        await p.keyboard.down('Escape')
        await p.keyboard.up('Escape')
        await shot(p, 'dismissed')
        expect.soft(await reply.count()).toBe(1)
        expect(await field.inputValue()).toBe('Keep @')
      }
      const body = await field.inputValue()
      await field.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 4, 'backward'))
      await p.keyboard.press('Escape')
      await shot(p, complete ? 'completed' : 'cancelled')
      expect(await reply.count()).toBe(0)
      expect(await field.inputValue()).toBe(body)
      expect(await field.evaluate(el => document.activeElement === el)).toBe(true)
      expect(await selection(field)).toEqual([0, 4, 'backward'])
      expect(await main.inputValue()).toBe('Other pane stays')
      expect(await selection(main)).toEqual([6, 10, 'backward'])
      expect(await side.locator('.new-divider').count()).toBe(1)
      expect(writes).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`held Escape on an empty reply cannot fall through to mark read ${theme}`, async () => {
    const p = await f.page('desktop', { theme })
    try {
      await f.go(p, `#/c/${f.demo.thread.id}`)
      const row = p.locator(`#m-${question}`)
      await row.press('Alt+Enter')
      await p.locator('.new-divider').waitFor()
      await row.press('r')
      const reply = p.getByRole('button', { name: 'Cancel reply' })
      await reply.waitFor()
      const box = p.locator('.composer textarea').first()
      await box.focus()
      const writes: string[] = []
      p.on('request', r => {
        if (r.method() === 'POST' && /\/messages$/.test(r.url())) writes.push('send')
        if (r.method() === 'PUT' && r.url().endsWith('/client/read') && r.postDataJSON().read?.[f.demo.thread.id]) writes.push('read')
      })
      await p.keyboard.down('Escape')
      await reply.waitFor({ state: 'detached' })
      await p.keyboard.down('Escape')
      await p.keyboard.up('Escape')
      await shot(p, 'empty-reply')
      expect(await box.inputValue()).toBe('')
      expect(await p.locator('.new-divider').count()).toBe(1)
      expect(writes).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`escaped source, rendered message bodies and copied text survive editing and replying ${theme}`, async () => {
    const p = await f.page('desktop', { theme })
    const copies: string[] = []
    try {
      await p.exposeFunction('saveCopy', (text: string) => copies.push(text))
      await p.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: (window as unknown as { saveCopy: (text: string) => void }).saveCopy } }))
      await f.go(p, `#/c/${f.demo.website.id}`)
      const box = p.locator('.composer textarea').first()
      const picker = p.getByRole('listbox', { name: 'Members' })
      const endpoint = `/client/channels/${f.demo.website.id}/messages`
      const who = f.demo.bot.user!.id
      const initial = String.raw`Literal \@owner and \@here \<@${who}>`
      const changed = String.raw`Edited \@owner and \@everyone \<@${who}>`
      await box.fill('Literal ')
      for (const ch of initial.slice(8)) {
        await p.keyboard.insertText(ch)
        expect(await picker.count()).toBe(0)
      }
      expect(await box.inputValue()).toBe(initial)
      await shot(p, 'writing')
      const response = p.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === 'POST')
      await p.keyboard.press('Enter')
      const original = await (await response).json()
      expect(original.content).toBe(initial)
      const row = p.locator(`#m-${original.id}`)
      await row.waitFor()
      expect(await row.locator('.markdown').first().textContent()).toContain(`Literal @owner and @here <@${who}>`)
      expect(await row.locator('.mention').count()).toBe(0)
      const draft = String.raw`Independent reply \@owner`
      await box.fill(draft)
      await row.focus()
      await p.keyboard.press('e')
      const edit = row.locator('.edit-box textarea')
      expect(await edit.inputValue()).toBe(initial)
      await edit.fill(changed)
      await shot(p, 'editing')
      const answer = p.waitForResponse(r => r.url().endsWith(`${endpoint}/${original.id}`) && r.request().method() === 'PATCH')
      await p.keyboard.press('Enter')
      const edited = await (await answer).json()
      await edit.waitFor({ state: 'detached' })
      expect(edited.content).toBe(changed)
      expect(await row.locator('.markdown').first().textContent()).toContain(`Edited @owner and @everyone <@${who}>`)
      expect(await row.locator('.mention').count()).toBe(0)
      await row.focus()
      await p.keyboard.press('Control+c')
      await expect.poll(() => copies).toEqual([changed])
      await shot(p, 'copied')
      await p.keyboard.press('r')
      await p.getByRole('button', { name: 'Cancel reply' }).waitFor()
      expect(await box.inputValue()).toBe(draft)
      const result = p.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === 'POST')
      await box.press('Enter')
      const reply = await (await result).json()
      expect(reply.message_reference.message_id).toBe(original.id)
      expect(reply.content).toBe(draft)
      const body = p.locator(`#m-${reply.id} .markdown`).first()
      expect(await body.textContent()).toContain('Independent reply @owner')
      expect(await body.locator('.mention').count()).toBe(0)
      const preview = p.locator(`#m-${reply.id} .reply-text`)
      await preview.waitFor()
      await shot(p, 'replied')
      const summary = await preview.innerText()
      // Mention metadata and the plain preview are separate observations.
      if (shots) fs.appendFileSync(path.join(shots, 'mentions.jsonl'), JSON.stringify({ theme,
        createEveryone: original.mention_everyone, editEveryone: edited.mention_everyone,
        createTarget: original.mentions?.some((u: { id: string }) => u.id === who),
        editTarget: edited.mentions?.some((u: { id: string }) => u.id === who),
        summary: summary.replaceAll(who, 'fixture-id'), expected: 'Edited @owner and @everyone <@fixture-id>' }) + '\n')
      expect(summary).toBe(`Edited @owner and @everyone <@${who}>`)
      expect(await preview.locator('.mention').count()).toBe(0)
    } finally { await p.context().close() }
  }, 30_000)

  test.skipIf(!behaviour)(`reply preview agrees with the rendered escaped and live mentions across lines ${theme}`, async () => {
    const p = await f.page('desktop', { theme })
    try {
      const who = f.demo.bot.user!.id, channel = f.demo.website.id
      const endpoint = `/client/channels/${channel}/messages`
      const source = [String.raw`\@here \<@${who}> \<#${channel}> \<@&12345>`,
        String.raw`\\<@!${who}> \\\<#${channel}> <#${channel}>`, '`\\@here <@' + who + '>`'].join('\n')
      await f.go(p, `#/c/${channel}`)
      const box = p.locator('.composer textarea').first()
      const write = async (text: string) => {
        await box.fill(text)
        const sent = p.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === 'POST')
        await box.press('Enter')
        const msg = await (await sent).json()
        expect(msg.content).toBe(text)
        return p.locator(`#m-${msg.id}`)
      }
      const row = await write(source)
      const body = row.locator('.markdown').first()
      await body.waitFor()
      const displayed = (await body.innerText()).replace(/\s+/g, ' ').trim()
      expect(displayed).toContain(`@here <@${who}> <#${channel}> <@&12345>`)
      // The body draws the channel's hash with an icon. A plain line uses '#'.
      expect(await body.locator('.channel-chip').count()).toBe(1)
      expect(displayed).toContain(`\\@Kimaki \\<#${channel}> website`)
      expect(displayed).toContain(`\\@here <@${who}>`)
      await row.press('r')
      await p.getByRole('button', { name: 'Cancel reply' }).waitFor()
      const reply = await write('Second reply')
      const line = reply.locator('.reply-text')
      await line.waitFor()
      await shot(p, 'paired-escapes')
      expect(await line.textContent()).toBe(displayed.replace(' website ', ' #website '))
    } finally { await p.context().close() }
  }, 30_000)
}
