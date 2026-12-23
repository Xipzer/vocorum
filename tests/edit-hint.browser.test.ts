// COM0021: editing a message in place, the hint under the box reads as Discord's, "escape to
// cancel • enter to save", and its two verbs are links that cancel and save. On a computer.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (behaviour) f = await startFold()
}, 60_000)
afterAll(async () => { if (behaviour) await f.stop() })

const post = (p: Page, channel: string, content: string) =>
  p.evaluate(([id, content]) => fetch(`/client/channels/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content }) }).then((r) => r.json() as Promise<{ id: string }>), [channel, content] as const)

for (const theme of ['vocorum','dark'] as const) test.skipIf(!behaviour)(`return to an active edit through the row menu ${theme}`, async () => {
  const p = await f.page('desktop', { theme })
  try {
    const channel = f.demo.website.id
    await f.go(p, `#/c/${channel}`)
    const { id } = await post(p, channel, 'Original row')
    const row = p.locator(`#m-${id}`), box = row.locator('.edit-box textarea')
    await row.waitFor()
    const composer = p.locator('.composer textarea').first()
    await composer.press('ArrowUp')
    await box.fill('Edited but not saved')
    await composer.fill('Independent draft')
    // The row's own padding, clear of the editor. Its first 8px are the channel list's resize handle,
    // which since d4c76c47 sits wholly on the chat side of the edge (18-columns.css).
    await row.click({button:'right',position:{x:12,y:5}})
    await p.getByRole('menuitem',{name:'Edit Message',exact:true}).click()
    await p.locator('.sheet-layer').waitFor({state:'detached'})
    if (process.env['HUB_SCREENSHOTS']) await p.screenshot({path:`${process.env['HUB_SCREENSHOTS']}/edit-${theme}.png`})
    expect(await box.inputValue()).toBe('Edited but not saved')
    expect(await composer.inputValue()).toBe('Independent draft')
    await box.press('Escape')
    await row.getByText('Original row').waitFor()
  } finally { await p.context().close() }
})

for (const theme of ['vocorum','dark']) test.skipIf(!behaviour)(`composition cancellation preserves the active edit and independent draft ${theme}`, async () => {
  const p = await f.page('desktop', { theme })
  try {
    const channel = f.demo.website.id
    await f.go(p, `#/c/${channel}`)
    const { id } = await post(p, channel, 'Before composition')
    const row = p.locator(`#m-${id}`), edit = row.locator('.edit-box textarea')
    await row.waitFor()
    const composer = p.locator('.composer textarea').first()
    await composer.press('ArrowUp')
    await edit.fill('Keep my revised text')
    await composer.fill('Keep the other draft')
    await edit.focus()
    await edit.evaluate(el => el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape', isComposing: true })))
    await p.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)))
    if (process.env['HUB_SCREENSHOTS']) await p.screenshot({path:`${process.env['HUB_SCREENSHOTS']}/composition-${theme}.png`})
    expect(await edit.count()).toBe(1)
    expect(await edit.inputValue()).toBe('Keep my revised text')
    expect(await composer.inputValue()).toBe('Keep the other draft')
    await edit.press('Escape')
    await row.getByText('Before composition').waitFor()
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('an edit committed before the answer was lost needs no second save', async () => {
  const p = await f.page('desktop')
  try {
    const channel = f.demo.website.id
    await f.go(p, `#/c/${channel}`)
    const { id } = await post(p, channel, 'Before the answer')
    const row = p.locator(`#m-${id}`)
    await row.getByText('Before the answer').waitFor()
    let sent = 0
    await p.route(`**/messages/${id}`, async route => {
      if (route.request().method() !== 'PATCH') return route.continue()
      sent++
      const response = await route.fetch()
      expect(response.ok()).toBe(true)
      await route.abort()
    })
    await p.locator('.composer textarea').first().press('ArrowUp')
    const box = row.locator('.edit-box textarea')
    await box.fill('Already saved on the hub')
    const lost = p.waitForEvent('requestfailed', r => r.method() === 'PATCH')
    await box.press('Enter')
    await lost
    await p.reload()
    await row.getByText('Already saved on the hub', { exact: true }).waitFor()
    await expect.poll(() => row.getByText('Review edit').count()).toBe(0)
    expect(sent).toBe(1)
  } finally { await p.context().close() }
}, 45_000)

// As Discord's: Enter with nothing changed only closes the box, and with no words left it asks whether the message goes.
test.skipIf(!behaviour)('an edit that changes nothing is not sent, and one with no words left asks to delete the message', async () => {
  const p = await f.page('desktop')
  try {
    const channel = f.demo.website.id
    await f.go(p, `#/c/${channel}`)
    const { id } = await post(p, channel, 'Said once')
    const row = p.locator(`#m-${id}`), box = row.locator('.edit-box textarea'), sent: string[] = []
    await row.getByText('Said once').waitFor()
    p.on('request', (r) => { if (r.url().includes(`/messages/${id}`) && r.method() !== 'GET') sent.push(r.method()) })
    const edit = () => p.locator('.composer textarea').first().press('ArrowUp')
    await edit()
    await box.fill('Said twice')
    await box.fill('Said once')
    await box.press('Enter')
    await box.waitFor({ state: 'detached' })
    await p.reload()
    await row.getByText('Said once', { exact: true }).waitFor()
    expect([await row.getByText('(edited)').count(), await row.getByText('Review edit').count(), sent]).toEqual([0, 0, []])

    await edit()
    await box.fill('  ')
    await box.press('Enter')
    const ask = p.locator('.sheet-layer', { hasText: 'Delete message?' })
    await ask.waitFor()
    await p.keyboard.press('Escape')
    await ask.waitFor({ state: 'detached' })
    expect([await box.inputValue(), sent]).toEqual(['  ', []])
    await box.press('Enter')
    await ask.getByRole('button', { name: 'Delete', exact: true }).or(ask.getByRole('menuitem', { name: 'Delete', exact: true })).click()
    await row.waitFor({ state: 'detached' })
    await expect.poll(() => sent).toEqual(['DELETE'])
  } finally { await p.context().close() }
}, 45_000)

// Sent, no answer, and the hub may still get it: closing the box would let the words he took back come after all.
test.skipIf(!behaviour)('words put back after an edit that got no answer are sent, and that edit can no longer arrive', async () => {
  const p = await f.page('desktop')
  try {
    const channel = f.demo.website.id
    await f.go(p, `#/c/${channel}`)
    const { id } = await post(p, channel, 'As it was')
    const row = p.locator(`#m-${id}`), box = row.locator('.edit-box textarea'), sent: string[] = []
    await row.getByText('As it was').waitFor()
    await p.route(`**/messages/${id}`, (route) => {
      if (route.request().method() !== 'PATCH') return route.continue()
      sent.push(route.request().postData()!)
      return sent.length === 1 ? route.abort() : route.continue()
    })
    await p.locator('.composer textarea').first().press('ArrowUp')
    await box.fill('A slip')
    await box.press('Enter')
    await expect.poll(() => sent.length).toBe(1)
    await expect.poll(() => box.evaluate((el) => (el as HTMLTextAreaElement).readOnly)).toBe(false)
    await box.fill('As it was')
    await box.press('Enter')
    await box.waitFor({ state: 'detached' })
    expect(sent.map((body) => JSON.parse(body).content)).toEqual(['A slip', 'As it was'])
    // The first one arrives now, late.
    expect(await p.evaluate(([channel, id, body]) => fetch(`/client/channels/${channel}/messages/${id}?late`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body }).then((r) => r.status), [channel, id, sent[0]!] as const)).toBe(409)
    await p.reload()
    await row.getByText('As it was', { exact: true }).waitFor()
    expect(await row.getByText('Review edit').count()).toBe(0)
  } finally { await p.context().close() }
}, 45_000)

test.skipIf(!behaviour)('the words under a picture can be taken away: the picture stays', async () => {
  const p = await f.page('desktop')
  try {
    const channel = f.demo.website.id
    await f.go(p, `#/c/${channel}`)
    const id = await p.evaluate(async (channel) => {
      const form = new FormData()
      form.append('file', new Blob(['Notes']), 'notes.txt')
      const up = await fetch('/client/uploads', { method: 'POST', body: form }).then((r) => r.json())
      return (await fetch(`/client/channels/${channel}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'The notes', attachmentIds: [up.id] }) }).then((r) => r.json())).id as string
    }, channel)
    const row = p.locator(`#m-${id}`), box = row.locator('.edit-box textarea')
    await row.getByText('The notes', { exact: true }).waitFor()
    await p.locator('.composer textarea').first().press('ArrowUp')
    await box.fill('')
    await box.press('Enter')
    await box.waitFor({ state: 'detached' })
    await p.reload()
    await row.getByText('notes.txt').waitFor()
    expect(await row.getByText('The notes', { exact: true }).count()).toBe(0)
  } finally { await p.context().close() }
}, 45_000)

test.skipIf(!behaviour)('a failed edit survives reload and waits for an explicit save', async () => {
  const p = await f.page('desktop')
  try {
    const channel = f.demo.website.id
    await f.go(p, `#/c/${channel}`)
    const { id } = await post(p, channel, 'Original headline')
    const row = p.locator(`#m-${id}`)
    await row.getByText('Original headline').waitFor()
    let attempts = 0
    await p.route(`**/messages/${id}`, route => {
      if (route.request().method() === 'PATCH' && ++attempts === 1) return route.fulfill({ status: 403, json: { message: 'Cannot update now' } })
      return route.continue()
    })
    await p.locator('.composer textarea').first().press('ArrowUp')
    const box = row.locator('.edit-box textarea')
    await box.fill('Revised headline')
    await box.press('Enter')
    await expect.poll(() => attempts).toBe(1)
    await p.reload()
    await row.waitFor()
    const recover = row.getByRole('button', { name: 'Review edit' })
    await expect.poll(() => recover.isVisible()).toBe(true)
    expect(await row.innerText()).toContain('Original headline')
    await recover.click()
    expect(await box.inputValue()).toBe('Revised headline')
    expect(attempts).toBe(1)
    await box.press('Enter')
    await box.waitFor({ state: 'detached' })
    await row.getByText('Revised headline', { exact: true }).waitFor()
    await p.reload()
    await row.waitFor()
    expect(await recover.count()).toBe(0)
    expect(attempts).toBe(2)
  } finally { await p.context().close() }
}, 45_000)

test.skipIf(!behaviour)('the edit hint reads as Discord\'s, and cancel and save do what Escape and Enter do', async () => {
  const p = await f.page('desktop')
  const channel = f.demo.website.id
  await f.go(p, `#/c/${channel}`)
  const { id } = await post(p, channel, 'The logo goes left.')
  const row = p.locator(`#m-${id}`)
  await row.getByText('The logo goes left.').waitFor()
  const edit = async () => {
    await p.locator('.composer textarea').first().click()
    await p.keyboard.press('ArrowUp')
    await row.locator('.edit-box textarea').waitFor()
  }
  await edit()
  const hint = row.locator('.edit-box .subtext')
  expect(await hint.innerText()).toBe('escape to cancel • enter to save')
  expect(await hint.locator('.link-button').allInnerTexts()).toEqual(['cancel', 'save'])
  // Cancel: the box goes and the text is as it was.
  await row.locator('.edit-box textarea').fill('The logo goes right.')
  await hint.getByRole('button', { name: 'cancel' }).click()
  await expect.poll(() => row.locator('.edit-box').count()).toBe(0)
  expect(await row.innerText()).toContain('The logo goes left.')
  // Save: the edit is sent and shown.
  await edit()
  await row.locator('.edit-box textarea').fill('The logo goes in the middle.')
  await hint.getByRole('button', { name: 'save' }).click()
  await expect.poll(() => row.locator('.edit-box').count()).toBe(0)
  await row.getByText('The logo goes in the middle.').waitFor()
  await p.context().close()
})
