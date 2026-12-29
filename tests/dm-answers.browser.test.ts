// In a direct message everything is told to the other anyway, and he is there already: a reply has no @ switch, and the
// menu of their message no "Message". In a server both stand there.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { memberDevice, pairedDevice } from './helpers.ts'
import { holdRow } from './hold-kit.ts'

let f: Fold, dm = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const owner = await pairedDevice(f.hub, 'messages'), peer = await memberDevice(f.hub, 'robin')
  dm = (await owner.json('/client/dms', { method: 'POST', json: { user_id: peer.userId } })).id
  for (const chat of [dm, f.demo.website.id]) await peer.device.json(`/client/channels/${chat}/messages`, { method: 'POST', json: { content: 'Shall I bring the oars?' } })
}, 60_000)
afterAll(async () => { await f?.stop() })

test.skipIf(!behaviour)('no @ switch over a reply and no "Message" in the menu of a direct message', async () => {
  const p = await f.page('phone', {}, { ios: true, touch: true })
  try {
    for (const [chat, there] of [[f.demo.website.id, 1], [dm, 0]] as const) {
      await f.go(p, `#/c/${chat}`)
      const theirs = p.locator('.message', { hasText: 'Shall I bring the oars?' }).last(), item = (name: string) => p.locator('.sheet').getByRole('menuitem', { name, exact: true })
      await theirs.waitFor()
      await holdRow(theirs)
      await item('Mention').waitFor()
      expect(await item('Message').count()).toBe(there)
      await item('Reply').tap()
      await p.locator('.reply-bar').getByText('Replying to').waitFor()
      expect(await p.locator('.reply-ping').count()).toBe(there)
      await p.getByRole('button', { name: 'Cancel reply' }).tap()
      await p.locator('.reply-bar').waitFor({ state: 'detached' })
    }
  } finally { await p.context().close() }
}, 60_000)
