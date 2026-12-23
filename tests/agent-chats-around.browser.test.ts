// A channel that is one conversation, on a hub that heard so from its computer: a finished run and a question reach the side
// list and the Inbox, and /links and /workspace answer there, as for a thread.
import path from 'node:path'
import { expect, test } from 'vitest'
import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js'
import { ready, shots, startFold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!ready)(`${size}: unread, the Inbox, /links and /workspace in a channel that is one conversation`, async () => {
    const f = await startFold()
    try {
      const { website, kimaki, thread, credential } = f.demo, phone = size === 'phone'
      const bot = (to: string, method: string, body: string, headers: Record<string, string>) => fetch(`${f.hub.localUrl}${to}`, { method, headers: { authorization: `Bot ${credential}`, ...headers }, body })
      expect((await bot('/hub/hello', 'POST', JSON.stringify({ features: ['delivery', 'delivery-v1'], chats: [website.id] }), { 'content-type': 'application/json' })).status).toBe(200)
      await website.send('Which font shall I take? I looked at three.')
      await waitFor(() => !!f.hub.sessions.summaryOf(website.id))
      const p = await f.page(size, {}, { ios: phone })
      const still = (name: string) => p.screenshot({ path: path.join(shots, `one-talk-around-${size}-${name}.png`) })
      await f.go(p, `#/c/${kimaki.id}`)
      await p.waitForTimeout(1500)

      await website.send('The page is built.\n-# *site ⋅ main ⋅ 1m 12s ⋅ 9% ⋅ studio-large*')
      await waitFor(() => f.hub.sessions.summaryOf(website.id)?.state === 'done')
      if (phone) await p.getByRole('button', { name: 'Channels' }).first().tap()
      const row = p.locator(`[data-nav="${website.id}"]`).first()
      await still('done')
      await website.send({ content: 'Shall I put it live?', components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId('go').setLabel('Put it live').setStyle(ButtonStyle.Success))] })
      await expect.poll(() => row.getAttribute('data-thread-activity')).toBe('waiting')
      await p.locator('.user-panel .inbox-button').click()
      await p.getByText('Shall I put it live?').first().waitFor()
      await still('inbox')
      if (!phone) {
        await p.getByRole('tab', { name: /Unreads/ }).click()
        const chat = p.locator('.unread-chat', { hasText: '#website' })
        await chat.getByText('The page is built.').waitFor()
        await still('unreads')
      }

      await thread.send(`This belongs to <#${website.id}>.`)
      const item = await bot(`/hub/workspace/${website.id}/items/fonts`, 'PUT', '# Three fonts', { 'content-type': 'text/markdown', 'x-ws-kind': 'doc', 'x-ws-title': encodeURIComponent('Three fonts') })
      expect(item.status, await item.text()).toBe(200)
      await f.go(p, `#/c/${website.id}`)
      const card = async (name: string) => {
        const box = p.locator('.composer textarea, .composer [contenteditable=true]').first()
        await box.fill(`/${name}`)
        await p.getByRole('option', { name: new RegExp(`/${name}`) }).first().waitFor()
        await box.press('Enter')
        await p.locator('.vcard .vcard-row, .vcard .vcard-line').first().waitFor()
        await still(name)
        const text = await p.locator('.vcard .vcard-body').innerText()
        await p.locator('.vcard').getByRole('button', { name: 'Close' }).click()
        return text
      }
      expect(await card('links')).toContain('Fix footer on short turns')
      expect(await card('workspace')).toContain('Three fonts')
    } finally { await f.stop() }
  }, 150_000)
