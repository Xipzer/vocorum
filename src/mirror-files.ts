// Files a Discord message shows through its components (Components V2: a File, a media
// gallery, a thumbnail). Discord lists them only there, with a signed link that stops
// working after a day. The mirror treats them as the message's attachments, so they are
// copied to the hub like any other file, and points the component at the copy.
import type { MirrorFile } from './mirror-voice.ts'

const CDN_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net'])
export function isDiscordCdn(url: string | undefined) {
  try {
    const parsed = new URL(url ?? '')
    return parsed.protocol === 'https:' && CDN_HOSTS.has(parsed.hostname)
  } catch {
    return false
  }
}

// …/attachments/<channel>/<attachment>/<name>
const FILE_PATH = /\/attachments\/\d{1,20}\/(\d{1,20})\/([^/]+)$/
type Shown = { url?: unknown; proxy_url?: unknown; attachment_id?: unknown; content_type?: unknown; width?: unknown; height?: unknown }
type Options = { isCdn?: (url: string | undefined) => boolean }

// Whether the hub has this file of the message: only then does its id let the message's readers load it. Before that the id
// is only what its sender calls it.
export const hasCopy = (a: MirrorFile) => Boolean(a.url) && !a.missing && !isDiscordCdn(a.url)

// A file as another computer sent it. What says that the hub has it is never the sender's to say.
export function asSent<T extends MirrorFile>(a: T): T {
  const { missing: _missing, gone: _gone, restored: _restored, mirror_voice_source: _voice, mirror_source: _source, ...file } = a
  return (isDiscordCdn(a.url) ? file : { ...file, url: '', proxy_url: '', missing: true }) as T
}

// Its id on Discord.
export const sentId = (a: MirrorFile) => a.mirror_source ?? a.id

// Every object under a `file` or `media` key, with the component that holds it.
function* shown(value: unknown): Generator<{ file: Shown; holder: Record<string, unknown> }> {
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) yield* shown(item)
    return
  }
  const holder = value as Record<string, unknown>
  for (const [key, inner] of Object.entries(holder)) {
    if ((key === 'file' || key === 'media') && inner && typeof inner === 'object' && !Array.isArray(inner)) yield { file: inner as Shown, holder }
    else yield* shown(inner)
  }
}

// The Discord attachment a shown file is, or null for anything else (a link elsewhere, a hub copy).
function attachmentOf(file: Shown, isCdn: NonNullable<Options['isCdn']>) {
  if (typeof file.url !== 'string' || !isCdn(file.url)) return null
  const path = FILE_PATH.exec(new URL(file.url).pathname)
  if (!path) return null
  let filename = path[2]!
  try {
    filename = decodeURIComponent(filename)
  } catch {
    /* kept as it is written */
  }
  return { id: typeof file.attachment_id === 'string' && /^\d{1,20}$/.test(file.attachment_id) ? file.attachment_id : path[1]!, filename }
}

const positive = (n: unknown) => (typeof n === 'number' && n > 0 ? n : undefined)

// The files a message's components show from Discord, as attachments.
export function componentFiles(components: unknown, { isCdn = isDiscordCdn }: Options = {}): MirrorFile[] {
  const files = new Map<string, MirrorFile>()
  for (const { file, holder } of shown(components)) {
    const found = attachmentOf(file, isCdn)
    if (!found || files.has(found.id)) continue
    const size = positive(holder['size']), width = positive(file.width), height = positive(file.height)
    files.set(found.id, {
      ...found,
      url: file.url as string,
      proxy_url: typeof file.proxy_url === 'string' ? file.proxy_url : (file.url as string),
      ...(typeof file.content_type === 'string' && { content_type: file.content_type }),
      ...(size && { size }),
      ...(width && height && { width, height }),
    })
  }
  return [...files.values()]
}

// The message's attachments with the files its components show added, each once.
export function withComponentFiles(message: { attachments?: MirrorFile[]; components?: unknown }, options: Options = {}): MirrorFile[] {
  const attachments = message.attachments ?? []
  const have = new Set(attachments.map(sentId))
  return [...attachments, ...componentFiles(message.components, options).filter((f) => !have.has(f.id))]
}

// The components with every shown file that has a hub copy among the attachments pointing at it.
export function pointAtCopies<T>(components: T, attachments: MirrorFile[], { isCdn = isDiscordCdn }: Options = {}): T {
  const copies = new Map(attachments.filter((a) => a.url && !a.missing && !isCdn(a.url)).map((a) => [sentId(a), a.url!]))
  if (!copies.size) return components
  const out = JSON.parse(JSON.stringify(components)) as T
  for (const { file } of shown(out)) {
    const copy = copies.get(attachmentOf(file, isCdn)?.id ?? '')
    if (copy) Object.assign(file, { url: copy, proxy_url: copy })
  }
  return out
}
