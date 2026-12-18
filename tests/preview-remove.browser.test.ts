import { expect, test } from 'vitest'
import { behaviour, startFold } from './fold-kit.ts'

for (const theme of ['vocorum', 'dark']) test.skipIf(!behaviour)(`only the author can remove previews, keeping the message and current draft (${theme})`, async () => {
  const f = await startFold()
  try {
    const thread = await f.demo.website.threads.create({ name: 'Reading list' })
    const url = 'https://example.org/reading'
    const embeds = [{ title: 'Reading list', description: 'Suggestions for the weekend', url }]
    const other = await thread.send({ content: `An earlier suggestion ${url}`, embeds })
    const mine = await f.hub.twin.simulateUserMessage({ channelId: thread.id, userId: f.owner, content: `A useful link ${url}`, embeds })
    const p = await f.page('desktop', { theme })
    const writes: unknown[] = []
    p.on('request', r => {
      if (r.method() === 'PATCH' && r.url().includes('/messages/')) writes.push({ path: new URL(r.url()).pathname, body: r.postDataJSON() })
    })
    await f.go(p, `#/c/${thread.id}`)
    const row = p.locator(`#m-${mine.id}`)
    const foreign = p.locator(`#m-${other.id}`)
    const box = p.locator('.composer textarea').first()
    const action = { name: 'Remove link previews', exact: true }
    const remove = row.getByRole('button', action)
    const accept = p.getByRole('menuitem', { name: 'Remove previews', exact: true })
    const shot = async (name: string) => {
      const dir = process.env['HUB_SCREENSHOTS']
      if (dir) await p.screenshot({ path: `${dir}/${name}-${theme}.png`, animations: 'disabled' })
    }
    await box.fill('Save the second link for later')
    await foreign.locator('.embed-card').hover()
    expect(await foreign.getByRole('button', action).count()).toBe(0)
    await row.locator('.embed-card').hover()
    await shot('hover')
    expect(await remove.count()).toBe(1)
    await remove.click()
    await accept.waitFor()
    await shot('confirm')
    await p.keyboard.press('Escape')
    await accept.waitFor({ state: 'detached' })
    expect(writes).toEqual([])
    await remove.press('Enter')
    await accept.waitFor()
    await f.hub.twin.simulateUserMessageEdit({ channelId: thread.id, messageId: mine.id, content: `A corrected link ${url}` })
    await row.getByText('A corrected link', { exact: false }).first().waitFor()
    await accept.waitFor({ state: 'detached' })
    expect(writes).toEqual([])
    await remove.press('Enter')
    await accept.click()
    await row.locator('.embeds').waitFor({ state: 'detached' })
    expect(writes).toEqual([{ path: `/client/channels/${thread.id}/messages/${mine.id}`, body: { suppress_embeds: true, edited_timestamp: expect.any(String) } }])
    await shot('hidden')
    expect(await box.inputValue()).toBe('Save the second link for later')
    await p.reload()
    await row.locator(`a[href="${url}"]`).first().waitFor()
    expect(await row.textContent()).toContain('A corrected link')
    expect(await row.locator('.embeds').count()).toBe(0)
    expect(await foreign.locator('.embed-card').count()).toBe(1)
  } finally { await f.stop() }
}, 60_000)
