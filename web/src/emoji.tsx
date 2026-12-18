// Unicode emoji drawn as Twemoji images (CC-BY 4.0, web/public/emoji), as Discord does: the
// same look on every system, even one with no emoji font. Each glyph is its own small file,
// fetched only when it is first shown. Form fields can't hold images; they fall back to the
// Twemoji font in styles/01-tokens-base.css.

import { useState, type ReactNode } from 'react'
import { api, type CustomEmojiInfo } from './api.ts'

const DIR = '/emoji/twemoji-17'

// Recommended emoji: flags, keycaps, skin tones, subdivision flags and joined sequences.
// Written out by property rather than as \p{RGI_Emoji}: WebKit runs that set in its regex
// interpreter, about a thousand times slower on the same text (15 ms against 0.01 ms for
// 2,000 characters of prose on macOS), and chat scans message text every time it changes.
// tests/emoji.browser.test.ts holds this pattern to the exact set for every vendored image.
const PATTERN =
  /(?:\p{RI}\p{RI}|[#*0-9]\uFE0F?\u20E3|(?!\p{RI})(?:\p{EBase}\p{EMod}|\p{Emoji_Presentation}\uFE0F?|\p{Extended_Pictographic}\uFE0F)(?:[\u{E0020}-\u{E007E}]+\u{E007F})?(?:\u200D(?:\p{EBase}\p{EMod}|\p{Extended_Pictographic}\uFE0F?))*)/gu

// The vendored files are named by code points without U+FE0F.
export const emojiUrl = (emoji: string) =>
  `${DIR}/${[...emoji]
    .map((ch) => ch.codePointAt(0)!)
    .filter((cp) => cp !== 0xfe0f)
    .map((cp) => cp.toString(16))
    .join('-')}.svg`

export function Emoji({ emoji, className, immediate }: { emoji: string; className?: string; immediate?: boolean }) {
  const [result, setResult] = useState<{ emoji: string; ok: boolean }>()
  const pending = immediate && result?.emoji !== emoji
  const failed = result?.emoji === emoji && !result.ok
  return <>
    {(failed || pending) && <span className={`emoji-text${className ? ` ${className}` : ''}`}>{emoji}</span>}
    {!failed && <img className={pending ? undefined : `emoji${className ? ` ${className}` : ''}`} hidden={pending} src={emojiUrl(emoji)} alt={emoji} draggable={false} loading={immediate ? 'eager' : 'lazy'} decoding="async" onLoad={immediate ? () => setResult({ emoji, ok: true }) : undefined} onError={() => setResult({ emoji, ok: false })} />}
  </>
}

// A server's own emoji (<:name:id>), served by the hub: it keeps working after a server
// leaves Discord, and Discord never learns who looks at it. Its name shows if it's missing.
export function CustomEmoji({ name, id, jumbo, fallback }: { name: string; id: string; jumbo?: boolean; fallback?: ReactNode }) {
  const [failed, setFailed] = useState<string>()
  if (failed === id) return fallback ?? `:${name}:`
  return <img key={id} className={`emoji${jumbo ? ' jumbo' : ''}`} src={`/client/emojis/${id}`} alt={`:${name}:`} title={`:${name}:`} draggable={false} loading="lazy" decoding="async" onError={() => setFailed(id)} />
}

const CUSTOM = /<a?:(\w+):(\d+)>/g

// Text with its emoji as images, custom ones included; plain text comes back unchanged.
export function emojify(text: string, key = 'e', className?: string): ReactNode[] {
  if (!text.includes('<')) return unicode(text, key, className)
  const out: ReactNode[] = []
  let last = 0
  let n = 0
  for (const m of text.matchAll(CUSTOM)) {
    if (m.index > last) out.push(...unicode(text.slice(last, m.index), `${key}u${n}`, className))
    out.push(<CustomEmoji key={`${key}c${n++}`} name={m[1]!} id={m[2]!} />)
    last = m.index + m[0].length
  }
  if (last === 0) return unicode(text, key, className)
  if (last < text.length) out.push(...unicode(text.slice(last), `${key}u${n}`, className))
  return out
}

function unicode(text: string, key: string, className?: string): ReactNode[] {
  // Every Unicode emoji sequence has a non-ASCII code unit, including keycaps.
  if (!/[^\x00-\x7f]/.test(text)) return [text]
  const out: ReactNode[] = []
  let last = 0
  let n = 0
  for (const m of text.matchAll(PATTERN)) {
    if (m.index > last) out.push(text.slice(last, m.index))
    out.push(<Emoji key={`${key}${n++}`} emoji={m[0]} className={className} />)
    last = m.index + m[0].length
  }
  if (last === 0) return [text]
  if (last < text.length) out.push(text.slice(last))
  return out
}


export const customTag = (e: CustomEmojiInfo) => `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>`
export function customParts(tag: string) {
  const match = /^<a?:(\w+):(\d+)>$/.exec(tag)
  return match ? { name: match[1]!, id: match[2]! } : null
}
export const customName = (tag: string) => customParts(tag)?.name ?? null

// A server's emoji, fetched once per server.
const servers = new Map<string, Promise<CustomEmojiInfo[]>>()
export function serverEmoji(guildId: string | undefined): Promise<CustomEmojiInfo[]> {
  if (!guildId) return Promise.resolve([])
  let list = servers.get(guildId)
  if (!list) {
    list = api.guildEmojis(guildId).catch(() => {
      servers.delete(guildId)
      return []
    })
    servers.set(guildId, list)
  }
  return list
}

// ":name:" typed or picked in the composer becomes the server's emoji when sent, as on
// Discord. Code spans and blocks are left alone.
export async function expandEmoji(text: string, guildId: string | undefined) {
  if (!/:\w+:/.test(text)) return text
  const byName = new Map((await serverEmoji(guildId)).map((e) => [e.name, e]))
  if (!byName.size) return text
  return text
    .split(/(```[\s\S]*?```|`[^`\n]*`)/)
    .map((part, i) => (i % 2 ? part : part.replace(/(?<![<\w]):(\w{2,64}):(?!\d)/g, (m, name: string) => (byName.has(name) ? customTag(byName.get(name)!) : m))))
    .join('')
}

// For names and labels: <E>{name}</E>.
export function E({ children }: { children: string | null | undefined }) {
  return <>{children ? emojify(children) : children}</>
}

// Copying a selection with emoji images gives the emoji, not gaps: the browser leaves images
// out of copied text. Line breaks come from the rendered layout, as in a normal copy.
export function emojiSelection(range: Range) {
  const fragment = range.cloneContents()
  const media = fragment.querySelectorAll<HTMLElement>('img.emoji, .sticker')
  if (!media.length) return null
  // Keep adjacent sticker names separate, including unavailable ones. Never
  // reinsert the remote sticker image into the page or into a rich paste.
  for (const el of media) {
    const name = el instanceof HTMLImageElement ? el.alt : el.textContent ?? ''
    el.replaceWith(name + (el.matches('.sticker') && el.nextElementSibling?.matches('.sticker') ? ' ' : ''))
  }
  const holder = document.createElement('div')
  holder.style.cssText = 'position:fixed;left:-10000px;top:0;white-space:pre-wrap;opacity:0;pointer-events:none'
  holder.append(fragment)
  document.body.append(holder)
  try { return { text: holder.innerText, html: holder.innerHTML } }
  finally { holder.remove() }
}

export function installEmojiCopy() {
  document.addEventListener('copy', (e) => {
    const selection = getSelection()
    if (!selection || selection.isCollapsed || !e.clipboardData || !selection.rangeCount) return
    const copy = emojiSelection(selection.getRangeAt(0))
    if (!copy) return
    e.clipboardData.setData('text/plain', copy.text)
    e.clipboardData.setData('text/html', copy.html)
    e.preventDefault()
  })
}
