// A page an agent publishes is one file with everything inside, films too: 33 MB before its first word, on any line.
// Here its films, sounds and large pictures are taken out, each a part at an address under the page's own, asked for
// when it is drawn or played. What is left is small. The page as it was published stays the original: what is
// downloaded, what its source shows. The small one and the parts are made from it and kept beside it (.previews), so
// they go with it and are in no backup.
//
// A part leaves only where an address does the same as the bytes did. A page that may read the bytes itself (draws them
// on a canvas, cuts the text up) keeps them. So nothing a page does changes, and one that is not understood is only slow.
import fs from 'node:fs'
import path from 'node:path'
import { imageSize } from './attachments.ts'
import { smaller } from './lossless.ts'
import { UNSIGNED } from './page-sign.ts'

/** Raised when a page would come out differently: the ones made before are made again. */
const MADE = 'page-2'
/** Text this short is no slower inside. */
const WORTH = 6 * 1024
const TYPES = 'image/(?:jpeg|png|webp|gif|avif)|video/(?:mp4|webm|quicktime)|audio/(?:mpeg|mp4|x-m4a|aac|ogg|webm|wav)'

type PageParts = { page: string; parts: Array<{ type: string; data: Buffer }> }

const letter = new Uint8Array(128)
for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/') letter[c.charCodeAt(0)] = 1

/** The long runs of base64 in a text: where each begins and ends. */
function runs(html: string) {
  const found: Array<[number, number]> = []
  // Any run that is long enough covers one of these places.
  for (let at = WORTH - 1; at < html.length; at += WORTH) {
    if (!letter[html.charCodeAt(at)]) continue
    let from = at, to = at + 1
    const before = found.at(-1)?.[1] ?? 0
    while (from > before && letter[html.charCodeAt(from - 1)]) from--
    while (to < html.length && letter[html.charCodeAt(to)]) to++
    for (let n = 0; n < 2 && html[to] === '='; n++) to++
    if (to - from >= WORTH) found.push([from, to])
    at = Math.max(at, to - 1)
  }
  return found
}

/** What stands between the brackets that open before `at`, without what stands in brackets of its own. */
function given(text: string, at: number) {
  let out = ''
  for (let deep = 0, end = Math.min(text.length, at + 1000); at < end && out.length < 300; at++) {
    const c = text[at]!
    if (c === '(') deep++
    else if (c !== ')') { if (!deep) out += c } else if (--deep < 0) return out
  }
  return '?'
}

/** What a film or a sound says of itself in its first bytes. */
function filmOf(data: Buffer) {
  const head = data.subarray(0, 12).toString('latin1')
  if (head.slice(4, 8) === 'ftyp') return head.slice(8) === 'M4A ' ? 'audio/mp4' : 'video/mp4'
  if (head.startsWith('\x1aE\xdf\xa3')) return 'video/webm'
  if (head.startsWith('OggS')) return 'audio/ogg'
  if (head.startsWith('ID3')) return 'audio/mpeg'
  if (head.startsWith('RIFF') && head.endsWith('WAVE')) return 'audio/wav'
  return null
}

// A page's own way to a film it carries as plain text in a block: text to bytes, bytes to a Blob, the Blob to an address.
// The block now says only which part it was, and here the Blob made of that gets the part's address.
const BLOBS = (base: string) => `<script>(()=>{const at=${JSON.stringify(base)},sign=${JSON.stringify(UNSIGNED)},own=URL.createObjectURL,part=new WeakMap
window.Blob=class Blob extends window.Blob{constructor(a,b){super(a,b);if(this.size<40&&a?.length===1){const t=typeof a[0]==='string'?a[0]:ArrayBuffer.isView(a[0])||a[0] instanceof ArrayBuffer?new TextDecoder().decode(a[0]):'';const n=/^vocorum-part:(\\d+)$/.exec(t)?.[1];if(n)part.set(this,at+n+'?'+sign)}}}
URL.createObjectURL=(b)=>part.get(b)??own.call(URL,b);document.currentScript.remove()})()</script>`

/** The first thing that asks for anything; a remark does not. */
const BEGINS = /<!--[\s\S]*?-->|<(?:script|link|style|body|img|video)\b/gi
/** What stands between a page's tags: remarks, scripts and styles. */
const BLOCKS = /(<!--[\s\S]*?-->|<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)\s*>)/i
/** A picture that waits until it is seen. Said before its address: WebKit fetches one whose script says it after that at once. */
const LAZY = `<script>(()=>{const own=Image,make=Document.prototype.createElement,lazy=(el)=>{if(el instanceof HTMLImageElement)el.setAttribute('loading','lazy');return el}
Document.prototype.createElement=function(...a){return lazy(make.apply(this,a))}
window.Image=function Image(...a){return lazy(new own(...a))};window.Image.prototype=own.prototype
Object.defineProperty(HTMLImageElement.prototype,'loading',{get:()=>'lazy',set(){}})
const words=(text)=>String(text).replace(/<img(?=\\s)/gi,'<img loading="lazy"'),html=Object.getOwnPropertyDescriptor(Element.prototype,'innerHTML'),put=Element.prototype.insertAdjacentHTML
Object.defineProperty(Element.prototype,'innerHTML',{...html,set(text){html.set.call(this,words(text))}})
Element.prototype.insertAdjacentHTML=function(at,text){put.call(this,at,words(text))};document.currentScript.remove()})()</script>`

/** A page made here, as its small copy in the Workspace's list shows it (WorkspaceList.tsx): of its pictures it asks for those that are
 *  seen there. All of them, that is every picture of every page in view, for a few px of each. One that draws with pictures that are not
 *  in it (on a canvas) waited for those for ever: it stays as it is. */
export const asLook = (page: string) => {
  if (/\bdrawImage\b|\bcreatePattern\b|\.decode\s*\(/.test(page)) return page
  let begun = false
  return page.replace(/<link rel="preload" as="image" href="[^"]*">/g, '').split(BLOCKS).map((piece, i) => (i % 2 ? piece : piece.replace(/<img(?=\s)/gi, '<img loading="lazy"'))).join('')
    .replace(BEGINS, (first) => (begun || first.startsWith('<!--') ? first : (begun = true, LAZY + first)))
}

/** The page without its large pieces, and those. `base`: the address its parts are under. Null: there is nothing to take out. */
export function takeApart(html: string, base: string): PageParts | null {
  // Marks the pieces in the outline of the page, so it may not be in it.
  if (/[\uE000\uE001]/.test(html)) return null
  const found = runs(html)
  if (!found.length) return null
  let outline = '', from = 0
  for (const [i, [start, end]] of found.entries()) {
    outline += `${html.slice(from, start)}\uE000${i}\uE001`
    from = end
  }
  outline += html.slice(from)

  // A remark, a script or a style that never ends would be read to the end of the page once for each that begins.
  const last = outline.toLowerCase()
  if ([['<!--', '-->'], ['<script', '</script'], ['<style', '</style']].some(([open, close]) => last.lastIndexOf(open!) > last.lastIndexOf(close!))) return null

  const DATA = `data:(${TYPES});base64,\uE000(\\d+)\uE001`
  // What the page does, without what it says: a Briefing's words are data in a block.
  const rest = outline.replace(new RegExp(DATA, 'g'), '').replace(/<script\b[^>]*\btype\s*=\s*["']?application\/json\b[\s\S]*?<\/script\s*>/gi, '')
  // It may look at what a picture or a film is made of, which it may do with its own bytes and not with an address.
  if (/getImageData|toDataURL|toBlob|createImageBitmap|texImage2D|captureStream|decodeAudioData|MediaSource|FileReader|\.arrayBuffer\b|new Worker\b/.test(rest)) return null
  const masks = /\bmask(?:-image|-border)?\s*:/i.test(rest)
  // Its scripts put such an address together, take one apart or ask whether something is one.
  const cuts = /["'`/^]data:(?!,?["'`])|;base64|split\(\s*["'`],["'`]\s*\)/.test(rest)
  const decodes = [...rest.matchAll(/\b(?:atob|fromBase64)\s*\(/g)].map((m) => given(rest, m.index + m[0].length))
  const blocks = decodes.length > 0 && decodes.every((of) => /^\s*[\w$.?!]+\.textContent(?:\.trim)?\s*$/.test(of)) && /\bnew Blob\s*\(/.test(rest) && /\bcreateObjectURL\b/.test(rest) && !cuts

  const parts: PageParts['parts'] = []
  const bytes = (i: number) => Buffer.from(html.slice(...found[i]!), 'base64')
  const put = (type: string, data: Buffer) => {
    // Shown twice is one part.
    const same = parts.findIndex((p) => p.type === type && p.data.equals(data))
    return same < 0 ? parts.push({ type, data }) - 1 : same
  }
  let films = false
  const attribute = new RegExp(`(<(?:img|video|audio|source|image)\\b(?:[^<>"']|"[^"]*"|'[^']*')*?\\s(?:src|poster|href|xlink:href)\\s*=\\s*)(["'])${DATA}\\2`, 'gi')
  const background = new RegExp(`(\\bbackground(?:-image)?\\s*:[^;{}]{0,300}?url\\(\\s*)((?:["']|&quot;)?)${DATA}\\2(?=\\s*\\))`, 'gi')
  const literal = new RegExp(`(["'\`])${DATA}\\1`, 'g')
  const address = (type: string, i: string) => `${base}${put(type, bytes(Number(i)))}?${UNSIGNED}`
  const inTags = (text: string) => {
    // One tag can have two: a film and its poster.
    for (let last = ''; last !== text;) {
      last = text
      text = text.replace(attribute, (_, lead: string, quote: string, type: string, i: string) => `${lead}${quote}${address(type, i)}${quote}`)
    }
    return inStyles(text)
  }
  const inStyles = (text: string) => {
    if (masks) return text
    for (let last = ''; last !== text;) {
      last = text
      text = text.replace(background, (_, lead: string, quote: string, type: string, i: string) => `${lead}${quote}${address(type, i)}${quote}`)
    }
    return text
  }
  const taken = outline.split(BLOCKS).map((piece) => {
    if (piece.startsWith('<!--')) return piece
    if (/^<style/i.test(piece)) return inStyles(piece)
    if (!/^<script/i.test(piece)) return inTags(piece)
    const type = /^<script\b[^>]*?\stype\s*=\s*["']?([\w/+.-]*)/i.exec(piece)?.[1]?.toLowerCase() ?? ''
    if (/^(?:|module|(?:text|application)\/(?:java|ecma)script|application\/json)$/.test(type)) {
      return cuts ? piece : piece.replace(literal, (_, quote: string, kind: string, i: string) => `${quote}${address(kind, i)}${quote}`)
    }
    const alone = /^(<script\b[^>]*>)\s*\uE000(\d+)\uE001\s*(<\/script\s*>)$/i.exec(piece)
    if (!alone || !blocks) return piece
    const data = bytes(Number(alone[2])), film = filmOf(data)
    if (!film) return piece
    films = true
    return `${alone[1]}${Buffer.from(`vocorum-part:${put(film, data)}`).toString('base64')}${alone[3]}`
  }).join('')
  if (!parts.length) return null
  // A browser draws with the kit it kept and asks for a newer one behind it: an older one knows no picture by its address.
  // So the pages made here name one it has not kept. (The kit's own files ask for each other the same way.)
  const page = taken.replace(/(\/kit\/v[23]\/kit\.js)(?=["'])/g, '$1?parts')
  // How large its pictures are, for the kit: a picture that is not here yet has its place, and nothing moves when it comes.
  const sizes = Object.fromEntries(parts.flatMap(({ type, data }, n) => {
    const { width, height } = type.startsWith('image/') ? imageSize(data) : { width: null, height: null }
    return width && height ? [[n, [width, height]]] : []
  }))
  // Each of these would be asked for only once the one before it is read, a way there and back every time: the kit's own
  // parts (v4 is a layer over v3 and asks for v3's by that same address), and what the page shows first.
  const over = /\/kit\/v4\/kit\.js(?=["'])/.test(page), kit = over ? '/kit/v3/' : /\/kit\/v[23]\/(?=kit\.js\?parts)/.exec(page)?.[0]
  const early = [
    ...(kit && Object.keys(sizes).length ? [`<meta name="vk-sizes" content='${JSON.stringify(sizes)}'>`] : []),
    ...(kit ? [...(over ? ['kit.js?parts'] : []), 'briefing.js?parts', 'viewer.js', 'pinch.js'].map((file) => `<link rel="modulepreload" href="${kit}${file}">`) : []),
    ...parts.flatMap(({ type }, n) => (type.startsWith('image/') ? [`<link rel="preload" as="image" href="${base}${n}?${UNSIGNED}">`] : [])).slice(0, 2),
  ].join('')
  // Before the first thing that asks for anything, which a remark is not.
  let begun = false
  const ready = page.replace(BEGINS, (first) => {
    if (begun || first.startsWith('<!--')) return first
    begun = true
    return `${early}${films ? BLOBS(base) : ''}${first}`
  })
  return { page: ready.replace(/\uE000(\d+)\uE001/g, (_, i: string) => html.slice(...found[Number(i)]!)), parts }
}

type Row = { id: string; filename: string }
type Part = { file: string; type: string }

export class Pages {
  private readonly making = new Map<string, Promise<string | null>>()
  // One at a time: a page is held whole while it is read.
  private line: Promise<unknown> = Promise.resolve()
  // Pages whose pictures are being made smaller, or were since the hub began.
  private readonly halved = new Set<string>()

  constructor(private readonly dir: string) {}

  private folder = (id: string) => path.join(this.dir, id, '.previews', MADE)
  private original = (row: Row) => path.join(this.dir, row.id, row.filename)

  /** The page without its large pieces, made now if it is not there. Null where nothing is taken out: the page itself is handed out. */
  async small(row: Row): Promise<string | null> {
    const file = path.join(this.folder(row.id), 'page.html')
    if (await there(file)) return file
    if (((await fs.promises.stat(this.original(row)).catch(() => null))?.size ?? 0) < WORTH) return null
    let job = this.making.get(row.id)
    if (!job) {
      job = this.line.then(() => this.make(row)).catch((error) => {
        console.warn(`[workspace] page ${row.id} stays whole:`, error instanceof Error ? error.message : error)
        return null
      })
      this.line = job
      this.making.set(row.id, job)
      // One that stays whole is not read again until the hub starts anew.
      void job.then((made) => { if (made) this.making.delete(row.id) })
    }
    return job
  }

  /** One of its parts, by number. Browsers keep a page, so one this hub has not made yet can be asked for its parts first. */
  async part(row: Row, n: string): Promise<Part | null> {
    if (!/^\d{1,4}$/.test(n)) return null
    const folder = this.folder(row.id)
    const types = () => fs.promises.readFile(path.join(folder, 'types.json'), 'utf8').then((text) => JSON.parse(text) as string[], () => null)
    const all = await types() ?? (await this.small(row) ? await types() : null), type = all?.[Number(n)]
    if (!type) return null
    const file = path.join(folder, n)
    if (type !== 'image/png') return { file, type }
    const half = await fs.promises.stat(`${file}.webp`).catch(() => null)
    if (!half) this.halve(row.id, folder, all!)
    return half?.size ? { file: `${file}.webp`, type: 'image/webp' } : { file, type }
  }

  /** Behind the page, which opens with its pictures as they are until then: the same ones in half the bytes. */
  private halve(id: string, folder: string, types: string[]) {
    if (this.halved.has(id)) return
    this.halved.add(id)
    void smaller(types.flatMap((type, n) => (type === 'image/png' ? [path.join(folder, String(n))] : [])))
  }

  private async make(row: Row): Promise<string | null> {
    const html = await fs.promises.readFile(this.original(row), 'utf8')
    const apart = takeApart(html, `/w/${row.id}/${encodeURIComponent(row.filename)}/`)
    if (!apart) return null
    const folder = this.folder(row.id), temp = `${folder}.${process.pid}`
    await fs.promises.rm(temp, { recursive: true, force: true })
    await fs.promises.mkdir(temp, { recursive: true })
    for (const [n, { data }] of apart.parts.entries()) await fs.promises.writeFile(path.join(temp, String(n)), data, { flush: true })
    await fs.promises.writeFile(path.join(temp, 'types.json'), JSON.stringify(apart.parts.map((p) => p.type)), { flush: true })
    await fs.promises.writeFile(path.join(temp, 'page.html'), apart.page, { flush: true })
    // The page may have been taken away meanwhile: nothing is left behind of it.
    if (!(await there(this.original(row)))) {
      await fs.promises.rm(path.join(this.dir, row.id), { recursive: true, force: true })
      throw new Error('it is gone')
    }
    await fs.promises.rename(temp, folder)
    this.halve(row.id, folder, apart.parts.map((p) => p.type))
    // What an older hub made of it.
    for (const name of await fs.promises.readdir(path.dirname(folder))) if (/^page-\d+$/.test(name) && name !== MADE) await fs.promises.rm(path.join(path.dirname(folder), name), { recursive: true, force: true }).catch(() => undefined)
    return path.join(folder, 'page.html')
  }
}
const there = (file: string) => fs.promises.access(file).then(() => true, () => false)
