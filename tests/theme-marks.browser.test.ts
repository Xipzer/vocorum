// The list's gutter marks and the cards' state edges in every theme, on one page whose theme changes under
// them. The marks lie at the list's own edge whatever the row's depth, a working row keeps its ring, unread
// shows in the name and never in the mark's colour, and every mark and edge is painted, not just declared.
import fs from 'node:fs'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { TextChannel } from 'discord.js'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let busy = '', unread = '', room = ''
const cards: Record<string, string> = {}
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const thread = async (name: string) => { const t = await f.demo.kimaki.threads.create({ name }); await t.send('Started.'); return t }
  busy = (await thread('Harbour survey')).id
  unread = (await thread('Tide tables')).id
  const guildId = f.hub.options.config.guildId
  room = (await f.hub.twin.simulateChannelCreate({ guildId, type: 0, name: 'charts' }) as { id: string }).id
  cards['callout'] = (await f.demo.thread.send('<callout accent="#f59e0b">\nRelease notes\n</callout>')).id
  const link = await f.demo.thread.send('https://example.org/project')
  const embeds = [{ type: 'article', url: 'https://example.org/project', title: 'Example project', description: 'A tool.', color: 0xf59e0b, provider: { name: 'Example' } }]
  await f.hub.twin.prisma.message.update({ where: { id: link.id }, data: { embeds: JSON.stringify(embeds) } })
  cards['link'] = link.id
  const job = await f.demo.thread.send('**Copy the charts** · 135 of 270 files · 50%')
  const put = (body: object) => fetch(`${f.origin}/hub/jobs/${f.demo.thread.id}/charts`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  await put({ label: 'Copy the charts', value: 135, max: 270, unit: 'files', message_id: job.id, state: 'running' })
  await put({ state: 'failed', error: 'exit 143' })
  cards['job'] = job.id
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const THEMES = [['vocorum'], ['light'], ['ash'], ['dark'], ['onyx'], ['dark', 'aurora'], ['light', 'mint-apple']] as const
type Rgb = [number, number, number]
const contrast = (a: Rgb, b: Rgb) => {
  const l = (c: Rgb) => { const [r, g, k] = c.map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * k! }
  const [hi, lo] = [l(a), l(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

for (const phone of [false, true]) test.skipIf(!ready)(`${phone ? 'phone' : 'computer'}: every theme keeps the marks and the edges`, async () => {
  const p = await f.page(phone ? { width: 440, height: 956 } : 'desktop', {}, phone ? { ios: true, touch: true } : {})
  const seen: object[] = []
  const wear = (theme: readonly string[]) => p.evaluate(([theme, gradient]) => {
    const d = document.documentElement.dataset
    if (theme === 'vocorum') delete d['theme']; else d['theme'] = theme!
    if (gradient) d['themeGradient'] = gradient; else delete d['themeGradient']
  }, theme)
  const pixels = async () => {
    const { data, info } = await sharp(await p.screenshot({ animations: 'disabled' })).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const dpr = info.width / p.viewportSize()!.width
    return (x: number, y: number): Rgb => { const i = (Math.floor(y * dpr) * info.width + Math.floor(x * dpr)) * 3; return [data[i]!, data[i + 1]!, data[i + 2]!] }
  }
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    for (const [kind, id] of Object.entries(cards)) {
      const card = p.locator(`#m-${id}`).locator({ callout: '.container.accented', link: '.embed-card', job: '.job-card' }[kind]!)
      await card.waitFor()
      for (const theme of THEMES) {
        await wear(theme)
        await card.scrollIntoViewIfNeeded()
        const b = (await card.boundingBox())!, at = await pixels(), y = b.y + b.height / 2
        const bar = at(b.x + 2.5, y), inside = at(b.x + 7, y), outside = at(b.x - 2, y)
        seen.push({ engine, phone, theme: theme.join(' '), kind, bar, edge: +contrast(bar, inside).toFixed(2) })
        expect.soft(contrast(bar, inside), `${kind}, ${theme.join(' ')}: the edge shows on its card`).toBeGreaterThan(1.5)
        expect.soft(contrast(bar, outside), `${kind}, ${theme.join(' ')}: nothing of it lies outside`).toBeGreaterThan(1.3)
      }
    }
    const row = (id: string) => p.locator(`.channel-list [data-nav="${id}"]`)
    const working = (await f.demo.kimaki.threads.fetch(busy))!
    await working.sendTyping()
    await working.send('-# ┣ shell _pnpm test_')
    for (const id of [unread, room]) await ((await f.demo.kimaki.client.channels.fetch(id)) as TextChannel).send('new')
    // Read on load: the kit's WebKit gets no live events.
    await p.reload()
    if (phone) await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.sidebar .user-panel').locator('visible=true').waitFor()
    await expect.poll(() => row(busy).getAttribute('data-thread-activity')).toBe('busy')
    for (const id of [unread, room]) await expect.poll(() => row(id).getAttribute('class')).toContain('unread')
    await p.waitForTimeout(600)
    for (const theme of THEMES) {
      await wear(theme)
      const named = theme.join(' ')
      const edge = await p.locator('.sidebar .channel-list').evaluate((e) => e.getBoundingClientRect().left)
      for (const [kind, id] of [['busy', busy], ['unread', unread], ['room', room]] as const) {
        await row(id).scrollIntoViewIfNeeded()
        const m = await row(id).evaluate((el) => {
          const r = el.getBoundingClientRect(), a = getComputedStyle(el, '::after')
          return { left: r.left + parseFloat(a.left), y: r.top + r.height / 2, height: parseFloat(a.height), halo: Boolean(el.querySelector('.mark-halo')), name: getComputedStyle(el.querySelector('.channel-name')!).color }
        })
        const at = await pixels(), mark = at(m.left + 1.5, m.y), beside = at(m.left + 1.5, m.y - 11)
        seen.push({ engine, phone, theme: named, kind, off: m.left - edge, mark, contrast: +contrast(mark, beside).toFixed(2), name: m.name, halo: m.halo })
        expect.soft(Math.abs(m.left - edge), `${kind}, ${named}: at the list's edge`).toBeLessThanOrEqual(0.5)
        expect.soft(contrast(mark, beside), `${kind}, ${named}: painted`).toBeGreaterThan(2.5)
        expect.soft(m.halo, `${kind}, ${named}: ring`).toBe(kind === 'busy')
      }
      const name = (id: string) => row(id).locator('.channel-name').evaluate((e) => getComputedStyle(e).color)
      expect.soft(await name(busy), `${named}: unread text beside a working mark`).toBe(await name(unread))
    }
  } finally {
    if (process.env['MARKS_TO']) { fs.appendFileSync(process.env['MARKS_TO'], seen.map((s) => JSON.stringify(s) + '\n').join('')); await p.screenshot({ path: `${process.env['MARKS_TO']}-${engine}-${phone ? 'phone' : 'desktop'}.png` }) }
    await p.context().close()
  }
}, 90_000)
