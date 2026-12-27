// What he writes in another script: the box runs from the side its words are read from, together with what is drawn under it (a
// link, code, the chips of a command), and @ and # find a name by the letters it is written in.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold, plan: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const { twin, options: { config: { guildId } } } = f.hub
  await twin.addGuildMember({ userId: await twin.createUser({ username: 'sara', globalName: 'سارة' }), guildId })
  await twin.createRole({ guildId, name: 'طاقم المرفأ', mentionable: true })
  plan = (await f.demo.website.threads.create({ name: '港口报告' })).id
}, 120_000)
afterAll(() => f?.stop())

test.skipIf(!behaviour)(`@ and # find a name by its own letters, ${engine}`, async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const box = p.locator('.composer textarea').first()
    for (const [typed, name, put] of [['@سا', 'سارة', '@سارة '], ['@طا', 'طاقم المرفأ', '@طاقم المرفأ '], ['#报告', '港口报告', '#港口报告 '], ['请看#报告', '港口报告', '请看#港口报告 ']] as const) {
      await box.fill('')
      await box.pressSequentially(typed)
      await p.locator('.slash-item', { hasText: name }).first().waitFor()
      await box.press('Enter')
      await expect.poll(() => box.inputValue(), { message: typed }).toBe(put)
    }
    // No space stands behind a name in Chinese.
    await box.press('Backspace')
    await box.pressSequentially('的第二页')
    await box.press('Enter')
    const sent = () => f.hub.twin.prisma.message.findFirst({ where: { channelId: f.demo.website.id }, orderBy: { id: 'desc' } }).then((m) => m?.content)
    await expect.poll(sent).toBe(`请看<#${plan}>的第二页`)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)(`a line stands on its own side in the box, with a link in it too, ${engine}`, async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const box = p.locator('.composer textarea').first(), under = p.locator('.composer .slash-backdrop > div')
    await box.fill('خطة المرفأ في https://example.com الآن.\nThe plan is at https://example.com now.')
    await under.waitFor()
    const at = await p.evaluate(() => {
      const field = document.querySelector<HTMLTextAreaElement>('.composer textarea')!, words = document.querySelector('.composer .slash-backdrop > div')!, s = getComputedStyle(field), box = field.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(words)
      const lines = new Map<number, DOMRect[]>()
      for (const r of range.getClientRects()) if (r.width > 1) lines.set(Math.round(r.top / 8), [...(lines.get(Math.round(r.top / 8)) ?? []), r])
      const left = box.left + parseFloat(s.paddingLeft), right = box.left + field.clientWidth - parseFloat(s.paddingRight)
      return { field: [s.unicodeBidi, s.textAlign], lines: [...lines.values()].map((all) => ({ left: Math.min(...all.map((r) => r.left)) - left, right: right - Math.max(...all.map((r) => r.right)) })) }
    })
    expect(at.field).toEqual(['plaintext', 'start'])
    expect(at.lines).toHaveLength(2)
    expect(Math.abs(at.lines[0]!.right), 'the first line begins at the right').toBeLessThan(2)
    expect(at.lines[0]!.left).toBeGreaterThan(20)
    expect(Math.abs(at.lines[1]!.left), 'the second at the left').toBeLessThan(2)
    expect(at.lines[1]!.right).toBeGreaterThan(20)
  } finally { await p.context().close() }
}, 60_000)
