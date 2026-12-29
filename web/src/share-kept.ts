// What another app shared, as the service worker keeps it on this device until it is sent or dropped (Share.tsx).

import { exclusive, sender } from './outbox.ts'

export const SHARE_CACHE = 'vocorum-share'

export type Attempt = { nonce: string; target: string; text: string; indices: number[]; refused?: boolean }
type Meta = { id?: string; owner?: string; title?: string; text?: string; url?: string; files?: number; attempt?: Attempt }
export type Shared = { id: string; owner: string; text: string; files: File[]; indices: number[]; attempt?: Attempt; /** Where he was sending it, when it opens again. */ target?: string | null }

export async function metadata(cache: Cache): Promise<Meta | undefined> {
  return (await cache.match('/share/meta'))?.json()
}

// A page shared from a browser is a title and a URL; a note is text that may hold the URL.
function sharedText(meta: { title?: string; text?: string; url?: string }) {
  const text = meta.text?.trim() ?? ''
  const url = meta.url?.trim() ?? ''
  const lines = [text ? '' : (meta.title?.trim() ?? ''), text, url && !text.includes(url) ? url : '']
  return lines.filter(Boolean).join('\n')
}

export const readShare = () => exclusive(SHARE_CACHE, async (): Promise<Shared | null> => {
  // Asked on every boot: opening a cache that is not there would create it.
  const owner = sender()
  if (!owner || !('caches' in window) || !(await caches.has(SHARE_CACHE))) return null
  const cache = await caches.open(SHARE_CACHE)
  const info = await metadata(cache)
  if (!info || (info.owner && info.owner !== owner)) return null
  // Older workers had a single set of numbered files and no generation id.
  const id = info.id ?? 'legacy'
  if (!info.owner) await cache.put('/share/meta', Response.json({ ...info, id, owner }))
  const { attempt } = info
  const indices = attempt?.indices ?? Array.from({ length: info.files ?? 0 }, (_, i) => i)
  const files: File[] = []
  for (const i of indices) {
    const hit = await cache.match(id === 'legacy' ? `/share/file/${i}` : `/share/file/${id}/${i}`)
    if (!hit) throw new Error('The shared files are incomplete.')
    files.push(new File([await hit.blob()], decodeURIComponent(hit.headers.get('x-name') ?? `file-${i + 1}`), { type: hit.headers.get('content-type') ?? '' }))
  }
  return { id, owner, text: attempt?.text ?? sharedText(info), files, indices, attempt }
})

export const discardShare = (shared?: Shared) => exclusive(SHARE_CACHE, async () => {
  // Sign-out clears every generation, even a corrupt one.
  if (!('caches' in window)) return
  if (!shared) { await caches.delete(SHARE_CACHE); return }
  if (!(await caches.has(SHARE_CACHE))) return
  const info = await metadata(await caches.open(SHARE_CACHE))
  if (info?.id === shared.id && info.owner === shared.owner) await caches.delete(SHARE_CACHE)
})

/** One he closed by mistake is kept again, as it stood in the dialog. Not over another that came meanwhile. */
export const keepShare = (shared: Shared) => exclusive(SHARE_CACHE, async () => {
  if (!('caches' in window) || sender() !== shared.owner || await caches.has(SHARE_CACHE)) return
  const cache = await caches.open(SHARE_CACHE), { id, owner, text, files, indices, attempt } = shared
  await Promise.all(files.map((file, i) => cache.put(id === 'legacy' ? `/share/file/${indices[i]}` : `/share/file/${id}/${indices[i]}`, new Response(file, { headers: { 'content-type': file.type, 'x-name': encodeURIComponent(file.name) } }))))
  await cache.put('/share/meta', Response.json({ id, owner, text, files: files.length, ...(attempt && { attempt }) } satisfies Meta))
})
