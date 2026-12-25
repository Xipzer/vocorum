// A bot's card may show a file of its own message: it names the file in place of an address (attachment://chart.png).
// As on Discord the file is then in the card, and not a second time under it.

import type { Attachment, Embed, EmbedMedia } from './api.ts'
import { spoilerFile } from '../../src/spoiler-files.ts'

const NAMED = 'attachment://'

export function cardFiles(embeds: Embed[], files: Attachment[]): { embeds: Embed[]; files: Attachment[] } {
  const placed = new Set<Attachment>()
  // A covered file stays under its cover, and one that is gone says so in its own place.
  const named = (url: string | undefined) => {
    const file = url?.startsWith(NAMED) ? files.find((a) => `${NAMED}${a.filename}` === url && a.url && !a.missing && !spoilerFile(a)) : undefined
    if (file) placed.add(file)
    return file
  }
  const media = (m: EmbedMedia | undefined) => {
    const file = named(m?.url)
    return file ? { url: file.url, width: file.width ?? undefined, height: file.height ?? undefined } : m
  }
  const icon = <T extends { icon_url?: string }>(of: T | undefined) => {
    const file = named(of?.icon_url)
    return file ? { ...of!, icon_url: file.url, proxy_icon_url: undefined } : of
  }
  const shown = embeds.map((e) => {
    const before = placed.size
    const next = { ...e, image: media(e.image), thumbnail: media(e.thumbnail), author: icon(e.author), footer: icon(e.footer) }
    return placed.size > before ? next : e
  })
  return placed.size ? { embeds: shown, files: files.filter((a) => !placed.has(a)) } : { embeds, files }
}
