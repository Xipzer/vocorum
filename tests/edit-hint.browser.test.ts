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
