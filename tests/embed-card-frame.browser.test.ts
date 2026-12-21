// A link card on a computer, as Discord's (MSG-026: Devices' capture of 21 Dec, a GitHub link in Discord's
// Windows app, Dark, walk/MSG-026/before-discord-win-classic-dark-link-preview.png). Its coloured bar is the
// card's left edge, 4px, with no grey line outside it; a 1px outline runs round the other three sides; the
// corners are 4. Inside: 10 above the site name, 12 after the bar, 16 on the right and below the picture. The
// site name is in the text colour at 500, not the muted grey.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let id = ''
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const m = await f.demo.website.send('link fixture: https://example.org/project')
  const embeds = [{ type: 'article', url: 'https://example.org/project', title: 'Example project: a tool', description: 'A tool. Contribute to it by creating an account.', color: 0x1e2327, provider: { name: 'Example' }, image: { url: 'https://example.org/og.png', proxy_url: 'https://images-ext-1.discordapp.net/external/x/og.png', width: 1200, height: 600 } }]
  await f.hub.twin.prisma.message.update({ where: { id: m.id }, data: { embeds: JSON.stringify(embeds) } })
  id = m.id
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)('desktop: a link card is Discord\'s frame, its bar the left edge, corners 4, 10 above the site name', async () => {
  const p = await f.page({ width: 1600, height: 1000 }, { theme: 'dark' })
  try {
    await p.route('https://images-ext-1.discordapp.net/**', (r) => r.fulfill({ contentType: 'image/png', body: PNG }))
    await f.go(p, `#/c/${f.demo.website.id}`)
    const card = p.locator(`#m-${id} .embed-card`)
    await card.locator('.embed-media img').waitFor()
    const m = await card.evaluate((el) => {
      const c = el.getBoundingClientRect(), s = getComputedStyle(el)
      const at = (sel: string) => el.querySelector(sel)!.getBoundingClientRect()
      const name = at('.embed-provider'), media = at('.embed-media')
      const site = getComputedStyle(el.querySelector('.embed-provider')!), text = getComputedStyle(el.querySelector('.embed-description')!)
      return {
        left: [s.borderLeftWidth, s.borderLeftColor], others: [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth],
        radius: s.borderTopLeftRadius, bar: getComputedStyle(el, '::before').content,
        above: Math.round(name.top - c.top), after: Math.round(media.left - c.left), right: Math.round(c.right - media.right),
        below: Math.round(c.bottom - media.bottom), wide: Math.round(c.width),
        site: [site.fontSize, site.fontWeight, site.color === text.color],
      }
    })
    expect(m).toEqual({ left: ['4px', 'rgb(30, 35, 39)'], others: ['1px', '1px', '1px'], radius: '4px', bar: 'none', above: 11, after: 16, right: 17, below: 17, wide: 433, site: ['12px', '500', true] })
  } finally { await p.context().close() }
}, 60_000)
