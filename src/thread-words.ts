// The words of a chat as somebody of another Vocorum may have them (passes.ts, connect-jobs.ts).

// What came from the other side: text, without what no eye sees (controls, marks that turn the direction, zero widths).
export const plain = (value: unknown, most: number) => (typeof value === 'string' ? value.slice(0, most * 2).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b\u200c\u200e\u200f\u2028-\u202f\u2060-\u206f\u3164\ufe00-\ufe0e\ufeff\uffa0\ufff0-\ufffb]|[\u{e0000}-\u{e0fff}]/gu, '').slice(0, most) : '')
export const title = (value: unknown, most: number) => plain(value, most).replace(/\s+/g, ' ').replace(/[<>`*_~|\\[\]]/g, '').trim()
export const list = (value: unknown, most: number): Record<string, any>[] => (Array.isArray(value) ? value.slice(0, most).filter((v) => v && typeof v === 'object') : [])

// The words of a card, whatever holds them.
const inside = (value: unknown): string[] => list(value, 50).flatMap((c) => [c['content'], c['label'], ...inside(c['components']), ...inside(c['items'])]).filter((t) => typeof t === 'string')

export type Said = { who: string; text: string; at: string }
type Page = { messages: unknown[]; more: boolean }

/** The newest words, oldest first, up to `most` letters. `read`: the page before a message, as that somebody may read it. */
export async function threadWords(read: (before: string | null) => Promise<Page>, most: number): Promise<{ said: Said[]; whole: boolean }> {
  const said: Said[] = []
  let size = 0, before: string | null = null
  for (;;) {
    const page = await read(before)
    for (const m of [...page.messages].reverse() as Array<Record<string, any>>) {
      const words = [m['content'], ...list(m['embeds'], 10).flatMap((e) => [e['title'], e['description']]), ...inside(m['components']), ...list(m['attachments'], 20).map((f) => `[file: ${f['filename']}]`)].filter(Boolean).join('\n')
      if ((size += words.length) > most) return { said, whole: false }
      if (words) said.unshift({ who: title(m['author']?.['global_name'] ?? m['author']?.['username'], 60) || 'Somebody', text: words, at: String(m['timestamp'] ?? '') })
    }
    const first = page.messages[0] as { id?: string } | undefined
    if (!page.more || !first?.id || first.id === before) return { said, whole: true }
    before = first.id
  }
}
