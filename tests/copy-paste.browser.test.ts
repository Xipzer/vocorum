// Another program gets the names a copy has. Pasted into a message here, or into one that is edited, the same copy means those
// people, roles and threads again: it reads as their names there, and goes out with their ids.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { copiedNow, emptied, fillWords, keysCopy, lit, menuOn, openWords, type Filled } from './copy-kit.ts'

let f: Fold, s: Filled
beforeAll(async () => { if (behaviour) { f = await startFold(); s = await fillWords(f) } }, 180_000)
afterAll(async () => { if (f) await f.stop() })

const box = (p: Page) => p.locator('.composer textarea').first()
const last = async () => (await f.hub.twin.prisma.message.findMany({ where: { channelId: s.room.id }, orderBy: { id: 'desc' }, take: 1 }))[0]!.content
const paste = async (p: Page, field = box(p)) => { await field.click(); await p.keyboard.press('ControlOrMeta+v') }
async function copyText(p: Page, id: string) {
  await emptied(p)
  await menuOn(p, p.locator(`#m-${id} .message-body`))
  await p.getByRole('menuitem', { name: 'Copy Text', exact: true }).click()
  return copiedNow(p)
}

test.skipIf(!behaviour)('a message, a callout and a selection name people elsewhere, and mean them again in the message box and in an edit', async () => {
  const p = await openWords(f, s, 'computer'), sam = `<@${s.sam}>`, crew = `<@&${s.crew.id}>`, garden = `<#${s.garden.id}>`
  try {
    const boat = await s.room.send({ flags: 32768, components: [{ type: 17, accent_color: 0xf59e0b, components: [{ type: 10, content: `**Boat:** ${sam} asks the ${crew} in ${garden}.` }] }] } as never)
    await p.locator(`#m-${boat.id}`).waitFor()
    expect(await copyText(p, boat.id)).toBe('**Boat:** @Sam asks the @harbour crew in #Garden pages.')
    await box(p).fill('Look: ')
    await paste(p)
    await expect.poll(() => box(p).inputValue()).toBe('Look: **Boat:** @Sam asks the @harbour crew in #Garden pages.')
    await p.keyboard.press('Enter')
    await expect.poll(last).toBe(`Look: **Boat:** ${sam} asks the ${crew} in ${garden}.`)

    // The words of a selection carry no mark of whom they mean, so the copy itself has to know.
    await emptied(p)
    await lit(p, [`#m-${boat.id}`, 'asks'], [`#m-${boat.id}`, 'pages'])
    expect((await keysCopy(p)).text).toBe('asks the @harbour crew in #Garden pages')
    await p.locator('.message:not(.sending)', { hasText: 'Look:' }).waitFor()
    await box(p).click()
    await p.keyboard.press('ArrowUp')
    const field = p.locator('.edit-box textarea, .edit-line textarea').first()
    await field.waitFor()
    await field.press('End')
    await p.keyboard.type(' She ')
    await p.keyboard.press('ControlOrMeta+v')
    await expect.poll(() => field.inputValue()).toBe('Look: **Boat:** @Sam asks the @harbour crew in #Garden pages. She asks the @harbour crew in #Garden pages')
    await p.keyboard.press('Enter')
    await expect.poll(last).toBe(`Look: **Boat:** ${sam} asks the ${crew} in ${garden}. She asks the ${crew} in ${garden}`)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('one who is unknown here stays whom he was, and a code that was written as a code stays one', async () => {
  const p = await openWords(f, s, 'computer')
  try {
    expect(await copyText(p, s.ids['names']!)).toMatch(/^@Sam and @harbour crew: see #Garden pages, :anchor: on .+, run \/model\. @unknown-user was there\.$/)
    await paste(p)
    await p.keyboard.press('Enter')
    await expect.poll(last).toMatch(new RegExp(`^<@${s.sam}> and <@&${s.crew.id}>: see <#${s.garden.id}>, :anchor: on .+, run /model\\. <@123456789012345678> was there\\.$`))
    const code = `Write \`<@${s.sam}>\` for her, or \\<@${s.sam}>.\n\`\`\`ts\nconst who = '<@${s.sam}>'\n\`\`\``
    expect(await copyText(p, s.ids['names in code']!)).toBe(code)
    await paste(p)
    await expect.poll(() => box(p).inputValue()).toBe(code)
    await box(p).fill('')
  } finally { await p.context().close() }
}, 90_000)
