// A page an agent publishes, taken apart by the hub: its films and large pictures leave it where an address does the same,
// and stay where the page may read them.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { expect, test } from 'vitest'
import { briefingPage, checkBriefing, type Briefing } from '../src/briefing.ts'
import { asLook, Pages, takeApart } from '../src/page-parts.ts'
import { signed, UNSIGNED } from '../src/page-sign.ts'

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(30_000)])
const FILM = Buffer.concat([Buffer.from([0, 0, 0, 32]), Buffer.from('ftypisom'), crypto.randomBytes(40_000)])
const picture = `data:image/jpeg;base64,${JPEG.toString('base64')}`
const film = `data:video/mp4;base64,${FILM.toString('base64')}`
const apart = (html: string) => takeApart(html, '/w/7/page.html/')

test('pictures and films in tags, in a background, in a script and in its data become addresses, and nothing else changes', () => {
  const page = (a: string, b: string, early = '') => `<!doctype html><!-- <style> ${picture} -->${early}<style>.a{color:red;background:#000 url("${a}") center}</style>
<img alt="<b>" src="${a}"><video controls poster='${a}' src='${b}'></video><div style="background-image:url(${a})">x</div>
<script>const all = { one: "${a}", two: '${b}' }; img.src = all.one</script><script type="application/json">{"p":"${a}"}</script><i>é</i>`
  const taken = apart(page(picture, film))!
  expect(taken.parts.every((p) => p.data.equals(p.type === 'video/mp4' ? FILM : JPEG))).toBe(true)
  // Whatever number each got, the words around them are the page's own.
  const words = (text: string) => text.replaceAll(picture, 'PICTURE').replaceAll(film, 'FILM').replace(/\/w\/7\/page\.html\/\d+\?ex=0{8}&hm=0{32}/g, 'ADDRESS')
  expect(words(taken.page)).toBe(words(page('ADDRESS', 'ADDRESS', '<link rel="preload" as="image" href="ADDRESS">')))
  // The same picture in six places is one.
  expect(taken.parts.map((p) => p.type).sort()).toEqual(['image/jpeg', 'video/mp4'])
  expect(signed(`/w/7/page.html/3?${UNSIGNED}`, 'ex=1&hm=2')).toBe('/w/7/page.html/3?ex=1&hm=2')
})

test('a film as text in a block of its own leaves too, where the page only makes a Blob of it', () => {
  const page = (reads: string) => `<body><script>const b = atob(${reads}); const u = URL.createObjectURL(new Blob([b]))</script><script type="text/plain" id="f">${FILM.toString('base64')}</script>`
  const taken = apart(page(`document.querySelector('#f').textContent.trim()`))!
  expect(taken.parts).toHaveLength(1)
  expect(taken.parts[0]!.data.equals(FILM)).toBe(true)
  expect(taken.page).toContain(`id="f">${Buffer.from('vocorum-part:0').toString('base64')}</script>`)
  // Read in any other way, it stays.
  for (const other of ['f.textContent.slice(4)', 'a + f.textContent', 'part(f.textContent)']) expect(apart(page(other)), other).toBeNull()
})

test('the pictures of a Briefing leave its data, and the kit takes them by their address', () => {
  const at = `/w/7/page.html/0?${UNSIGNED}`
  const told = { title: 'Where it "data:" stands', sections: [{ title: 'Screens', items: [{ id: 'a', title: 'This one?', choices: [{ label: 'Yes' }, { label: 'No' }], pictures: [{ src: picture, caption: 'New' }] }] }] }
  const taken = apart(briefingPage((checkBriefing(told) as { briefing: Briefing }).briefing, 'Screens'))!
  expect(taken.parts).toHaveLength(1)
  const spec = JSON.parse(/data-vk-briefing>(.*?)<\/script>/s.exec(taken.page)![1]!)
  expect(JSON.stringify(spec)).toContain(at)
  // The kit checks it as it draws, and the app as it is sent.
  expect(checkBriefing(JSON.parse(signed(JSON.stringify(spec), `ex=6b54d689&hm=${'a'.repeat(32)}`)))).not.toHaveProperty('invalid')
  expect(checkBriefing(JSON.parse(JSON.stringify(spec).replace(at, 'https://example.com/a.png')))).toHaveProperty('invalid')
  // A browser draws with the kit it kept: this page names one it has not.
  expect(taken.page).toContain('src="/kit/v3/kit.js?parts"')
})

test('the kit is told how large the pictures are, so that one that is still coming has its place', () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from('IHDR'), Buffer.from([0, 0, 1, 0x86, 0, 0, 3, 0x4c]), crypto.randomBytes(9000)])
  const page = (kit: string) => apart(`<!doctype html><html><head>${kit}</head><body><img src="data:image/png;base64,${png.toString('base64')}"><img src="${picture}">`)!.page
  expect(page('<script type="module" src="/kit/v3/kit.js"></script>')).toContain(`<meta name="vk-sizes" content='{"0":[390,844]}'>`)
  // The newest is a layer over v3, whose files the page asks for at once.
  const newest = page('<script type="module" src="/kit/v4/kit.js"></script>')
  expect(newest).toContain(`<meta name="vk-sizes" content='{"0":[390,844]}'>`)
  expect(newest).toContain('<link rel="modulepreload" href="/kit/v3/kit.js?parts">')
  expect(fs.readFileSync(new URL('../web/workspace-kit/v4/kit.js', import.meta.url), 'utf8')).toContain("from '../v3/kit.js?parts'")
  // Nobody else asks.
  expect(page('')).not.toContain('vk-sizes')
})

test('as a small copy a page asks for the pictures seen in it alone, whoever puts them in, and is the same otherwise', () => {
  const look = asLook(apart(`<!doctype html><!-- <img src="1"> --><title>x</title><style>.a{}</style><IMG alt="a" src="${picture}"><p>an &lt;img src</p><script>const one = '<img src="2">'</script>`)!.page)
  const lazy = /<script>\(\(\)=>\{const own=Image[\s\S]*?<\/script>/
  expect(look.match(lazy)).not.toBeNull()
  // First of all, and with no picture asked for ahead.
  expect(look.indexOf('const own=Image')).toBeLessThan(look.indexOf('<style'))
  expect(look.replace(lazy, '')).toBe(`<!doctype html><!-- <img src="1"> --><title>x</title><style>.a{}</style><img loading="lazy" alt="a" src="/w/7/page.html/0?${UNSIGNED}"><p>an &lt;img src</p><script>const one = '<img src="2">'</script>`)
  // Drawn with, not shown: such a picture is never seen, and would never come.
  for (const does of ['ctx.drawImage(img, 0, 0)', "ctx.createPattern(img, 'repeat')", 'await img.decode()']) {
    const page = `<img src="1"><script>${does}</script>`
    expect(asLook(page)).toBe(page)
  }
})

test('a page that may read the bytes keeps them', () => {
  const img = `<img src="${picture}">`
  for (const reads of ['ctx.getImageData(0, 0, 1, 1)', 'canvas.toDataURL()', 'new FileReader()']) expect(apart(`${img}<script>${reads}</script>`), reads).toBeNull()
  for (const cuts of ["s.startsWith('data:image')", "s.split(',')[1]", "'data:image/jpeg;base64,' + rest"]) {
    const taken = apart(`${img}<script>const s = "${picture}"; ${cuts}</script>`)!
    expect(taken.parts, cuts).toHaveLength(1)
    expect(taken.page.includes(`const s = "${picture}"`), cuts).toBe(true)
  }
  // A mask is drawn only from an address that says anybody may read it.
  expect(apart(`<style>.a{mask-image:url(${picture})}</style>`)).toBeNull()
  expect(apart('<p>No picture</p>')).toBeNull()
  expect(apart(`<img src="data:image/png;base64,${'A'.repeat(400)}">`)).toBeNull()
})

test('a page made to be hard to read does not hold the hub up', () => {
  for (const odd of ['<!--', '<script>', '<style>', 'atob(', '<img "', 'background:url(']) {
    const began = Date.now()
    apart(`<!doctype html><img src="${picture}">${odd.repeat(200_000 / odd.length)}`)
    expect(Date.now() - began, odd).toBeLessThan(1000)
  }
})

test('a page a browser kept gets its pictures from a hub that has not made it again yet, and what an older one made goes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'page-parts-')), row = { id: '7', filename: 'page.html' }, kept = path.join(dir, '7', '.previews')
  fs.mkdirSync(path.join(kept, 'page-1'), { recursive: true })
  fs.writeFileSync(path.join(dir, '7', 'page.html'), `<img src="${picture}">`)
  const pages = new Pages(dir)
  // The page itself is not asked for: the browser has it.
  const [part, same] = await Promise.all([pages.part(row, '0'), pages.part(row, '0')])
  expect(part).toMatchObject({ type: 'image/jpeg' })
  expect(same).toEqual(part)
  expect(fs.readFileSync(part!.file).equals(Buffer.from(picture.split(',')[1]!, 'base64'))).toBe(true)
  expect(fs.readdirSync(kept)).toEqual([path.basename(path.dirname(part!.file))])
  expect(await pages.part(row, '1')).toBeNull()
  fs.rmSync(dir, { recursive: true })
})

test('a picture without loss is handed out in fewer bytes once it is made, with the same pixels, and one a browser would draw otherwise as it is', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'page-parts-')), row = { id: '8', filename: 'page.html' }
  // Lines of a screen: flat areas and steps, some of it see-through.
  const width = 400, height = 300, raw = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw.set([(x * y) % 251, x % 7 ? 40 : 200, y % 11 ? 44 : (x * 13) % 256, x > 350 ? (y % 3) * 100 : 255], (y * width + x) * 4)
  const plain = await sharp(raw, { raw: { width, height, channels: 4 } }).png().toBuffer()
  const own = await sharp(raw, { raw: { width, height, channels: 4 } }).withIccProfile('p3').png().toBuffer()
  fs.mkdirSync(path.join(dir, '8'))
  fs.writeFileSync(path.join(dir, '8', 'page.html'), [plain, own].map((png) => `<img src="data:image/png;base64,${png.toString('base64')}">`).join(''))
  const pages = new Pages(dir)
  // It is there at once, as it was published.
  const first = await pages.part(row, '0')
  expect([first!.type, fs.readFileSync(first!.file).equals(plain)]).toEqual(['image/png', true])
  await expect.poll(async () => (await pages.part(row, '0'))!.type, { timeout: 20_000 }).toBe('image/webp')
  const half = fs.readFileSync((await pages.part(row, '0'))!.file)
  expect(half.length).toBeLessThan(plain.length * 0.9)
  expect((await sharp(half).raw().toBuffer()).equals(raw)).toBe(true)
  await expect.poll(() => fs.existsSync(`${first!.file.slice(0, -1)}1.webp`), { timeout: 20_000 }).toBe(true)
  expect((await pages.part(row, '1'))!.type).toBe('image/png')
  // The page itself, which is what is downloaded, is untouched.
  expect(fs.readFileSync(path.join(dir, '8', 'page.html'), 'utf8')).toContain(plain.toString('base64'))
  fs.rmSync(dir, { recursive: true })
}, 60_000)
