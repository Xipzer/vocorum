// A highlighted row has the same room above what it starts with and under what it ends with, whatever that is: words,
// a button, a picture, a file, a card, reactions.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold, id = '', waiting = '', ask = ''
const rows: Record<string, string> = {}
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const owner = await pairedDevice(f.hub, 'mention-room')
  const thread = await f.demo.website.threads.create({ name: 'Rows that name him' })
  id = thread.id
  const hey = `<@${f.owner}> `, button = { type: 1, components: [{ type: 2, style: 3, custom_id: 'x', label: 'Sign in' }] }
  const file = (name: string, attachment: Buffer) => ({ files: [{ name, attachment }] })
  const answer = () => owner.json(`/client/channels/${id}/messages`, { method: 'POST', json: { content: 'And then?' } })
  const say = async (name: string, message: object) => {
    for (const place of ['first', 'next']) {
      // The first of a run has a face: what he wrote stands before it.
      if (place === 'first') await answer()
      const sent = await thread.send(message as Parameters<typeof thread.send>[0])
      if (name === 'reactions') await sent.react('👍')
      rows[`${name}, ${place}`] = sent.id
    }
  }
  await say('words', { content: `${hey}Two lines of words,\nand here they end.` })
  await say('button', { content: `${hey}The login ends today.`, components: [button] })
  await say('picture', { content: `${hey}A picture`, ...file('a.png', png) })
  await say('file', { content: `${hey}A file`, ...file('a.zip', Buffer.from('zip')) })
  await say('card', { content: `${hey}A card`, embeds: [{ title: 'Card', description: 'Its words' }] })
  await say('reactions', { content: `${hey}Liked` })
  await answer()
  // The last to speak waits for him: its row is lit until he answers.
  const waits = await f.demo.kimaki.threads.create({ name: 'A login that ends' })
  waiting = waits.id
  ask = (await waits.send({ content: `${hey}The login ends today.`, components: [button] })).id
}, 90_000)
afterAll(async () => { await f?.stop() })

for (const size of ['desktop', 'phone', 'tablet'] as const) test.skipIf(!behaviour)(`a row that names him: the same room above and below, ${size}`, async () => {
  const p = await f.page(size === 'tablet' ? { width: 1194, height: 834 } : size, {}, size === 'desktop' ? {} : { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${id}`)
    await p.locator(`#m-${Object.values(rows).at(-1)}`).waitFor()
    await p.waitForTimeout(500)
    // How far inside the row's edges its picture (else its words) begins and its last part ends.
    const room = (rows: Record<string, string>) => p.evaluate((rows) => Object.fromEntries(Object.entries(rows).map(([name, id]) => {
      const row = document.getElementById(`m-${id}`)!, box = row.getBoundingClientRect()
      const drawn = [...row.querySelectorAll('.message-body :is(.avatar, .paragraph, .action-row, .attachments, .embeds, .reactions, .thread-card)')].map((e) => e.getBoundingClientRect()).filter((r) => r.height)
      return [name, [Math.min(...drawn.map((r) => r.top)) - box.top, box.bottom - Math.max(...drawn.map((r) => r.bottom))].map((n) => Math.round(n * 10) / 10)]
    })), rows)
    const shot = async (name: string) => { if (process.env['SHOTS']) await p.screenshot({ path: `${process.env['SHOTS']}/${name}-${size}.png` }) }
    await shot('room')
    const edge = size === 'tablet' ? 3.5 : 4, words = size === 'desktop' ? 2 : size === 'phone' ? 4 : 1.5
    const read = await room(rows)
    for (const name of Object.keys(rows)) expect.soft(read[name], name).toEqual([name.endsWith('first') ? edge : words, name.startsWith('words') ? words : edge])
    // One that waits for his answer has more, the same on both sides too.
    await f.go(p, `#/c/${waiting}`)
    await p.locator(`#m-${ask}.needs .action-row`).waitFor()
    await p.waitForTimeout(300)
    await shot('waits')
    const wide = size === 'phone' ? 8 : 10
    expect((await room({ ask }))['ask']).toEqual([wide, wide])
  } finally { await p.context().close() }
}, 60_000)
