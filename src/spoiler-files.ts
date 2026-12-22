// Which of a message's files are covered, for everything that lists or names a file outside its own place in
// the message: a snippet, the Media, Files and Pins tabs, the Workspace, a reply's or an inbox row's line. A file
// is covered by its own mark, or by the component it stands in: a thumbnail, a gallery's item, a file or a box
// around them sent with `spoiler: true`, of which the file itself says nothing. Covered in one place of its
// message is covered in every list. What draws the components draws their covers (web/src/components.tsx) and
// takes the message's files as they are: marked here, a file in a box would be covered twice.

export type FileMark = { id: string; filename?: string; url?: string; proxy_url?: string; flags?: number; spoiler?: boolean }

/** A file sent as a spoiler, however it was marked: Discord's SPOILER_ name, its attachment flag, or the hub's own `spoiler`. */
export const spoilerFile = (a: { filename?: string; flags?: number; spoiler?: boolean }) => Boolean(a.filename?.startsWith('SPOILER_') || ((a.flags ?? 0) & 8) !== 0 || a.spoiler)

/** Whether an address is this attachment: its URL, its name as attachment://, or its id in the path. */
export function sameFile(url: unknown, a: FileMark): boolean {
  if (typeof url !== 'string' || !url) return false
  if ([a.url, a.proxy_url, `attachment://${a.filename}`].includes(url)) return true
  try { const u = new URL(url, 'https://hub.invalid'); return /^(https?:)$/.test(u.protocol) && u.pathname.split('/').at(-2) === a.id && u.pathname.includes('/attachments/') } catch { return false }
}

// The addresses under a cover, at any depth.
function coveredMedia(value: unknown, covered: boolean, found: unknown[]): unknown[] {
  if (Array.isArray(value)) for (const inner of value) coveredMedia(inner, covered, found)
  else if (value && typeof value === 'object') {
    const part = value as { spoiler?: unknown; media?: Media; file?: Media; components?: unknown; items?: unknown; accessory?: unknown }
    const under = covered || Boolean(part.spoiler)
    if (under) for (const media of [part.media, part.file]) if (media && typeof media === 'object') found.push(media.url, media.proxy_url)
    for (const inner of [part.components, part.items, part.accessory]) if (inner) coveredMedia(inner, under, found)
  }
  return found
}
type Media = { url?: unknown; proxy_url?: unknown } | null

/** A message's files as a list shows them: one that only its component covers carries the mark (`spoiler`) itself. */
export function listedFiles<A extends FileMark>(message: { attachments?: A[] | null; components?: unknown }): A[] {
  const files = message.attachments ?? []
  const covered = files.length ? coveredMedia(message.components, false, []) : []
  return covered.length ? files.map((a) => (!spoilerFile(a) && covered.some((url) => sameFile(url, a)) ? { ...a, spoiler: true } : a)) : files
}
