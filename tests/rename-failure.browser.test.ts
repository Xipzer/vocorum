// Renaming a thread in the chat header, when the hub refuses the name or cannot be reached: the
// name he typed is not lost. The field comes back holding it, the reason is shown, and the thread
// keeps its old name until a save succeeds. Both engines (FOLD_ENGINE=webkit).

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (behaviour) f = await startFold()
}, 60_000)
afterAll(async () => {
  await f?.stop()
})

const named = async (id: string) => (await f.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id } })).name

for (const failure of ['refused', 'unreachable'] as const) {
  test.skipIf(!behaviour)(`header rename: a ${failure} save gives the typed name back`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: `Name before ${failure}` })
    await f.hub.events.flush()
    const p = await f.page('desktop')
    const id = thread.id
    const before = await named(id)
    const name = `Renamed while ${failure}`
    const sent: string[] = []
    let fail = true
    try {
      await p.route(`**/client/channels/${id}`, (r) => {
        if (r.request().method() !== 'PATCH') return r.fallback()
        sent.push(r.request().postDataJSON().name)
        if (!fail) return r.fallback()
        return failure === 'refused' ? r.fulfill({ status: 403, json: { error: 'You cannot rename this thread.' } }) : r.abort()
      })
      await f.go(p, `#/c/${id}`)
      await p.locator('.chat-header').getByRole('button', { name: 'More' }).first().click()
      await p.getByRole('menuitem', { name: 'Rename' }).click()
      const field = p.locator('.chat-titles input.rename')
      await expect.poll(() => field.inputValue()).toBe(before)
      await field.fill(name)
      await field.press('Enter')
      await expect.poll(() => sent).toEqual([name])
      const reason = failure === 'refused' ? 'You cannot rename this thread.' : 'Can’t reach the hub'.replace('’', "'")
      await p.getByText(reason, { exact: false }).first().waitFor()
      // Not saved: the field is back with what he typed, and the thread is as it was.
      await field.waitFor()
      expect(await field.inputValue()).toBe(name)
      expect(await named(id)).toBe(before)

      // Saving again once the hub takes it renames the thread and closes the field.
      fail = false
      await field.press('Enter')
      await expect.poll(() => sent).toEqual([name, name])
      await expect.poll(() => named(id)).toBe(name)
      await field.waitFor({ state: 'detached' })
      expect(await p.locator('.chat-titles input.rename').count()).toBe(0)
    } finally {
      await p.context().close()
    }
  }, 60_000)
}
