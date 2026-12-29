// "Share to…": what another app shared through the share sheet. The service worker keeps
// the shared text and files on this device (Cache Storage) until Send uploads them to the
// picked channel, thread or DM; Cancel deletes them. The places are Forward's (DestinationPicker.tsx).

import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from './api.ts'
import { DestinationPicker } from './DestinationPicker.tsx'
import { Dialog } from './Dialog.tsx'
import { HoldRow } from './HoldRow.tsx'
import { focusHome, liveRows } from './live-rows.ts'
import { useDesktop } from './viewport.ts'
import { Icon } from './icons.tsx'
import { SendButton } from './SendButton.tsx'
import { store } from './store.ts'
import { FormError, reasonFor } from './ErrorNote.tsx'
import { exclusive, nonceNow, once, sender, stands } from './outbox.ts'
import { fits } from './window-fits.ts'

const SHARE_CACHE = 'vocorum-share'

type Attempt = { nonce: string; target: string; text: string; indices: number[]; refused?: boolean }
type Meta = { id?: string; owner?: string; title?: string; text?: string; url?: string; files?: number; attempt?: Attempt }
export type Shared = { id: string; owner: string; text: string; files: File[]; indices: number[]; attempt?: Attempt; /** Where he was sending it, when it opens again. */ target?: string | null }

async function metadata(cache: Cache): Promise<Meta | undefined> {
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

// The share is no longer this dialog's to send, in words for him.
class Taken extends Error {}

export function ShareDialog({ shared, onSent, onClose }: { shared: Shared; onSent: (channelId: string) => void; /** `left`: what it held. */ onClose: (left: Shared) => void }) {
  const desktop = useDesktop()
  const [target, setTarget] = useState<string | null>(shared.attempt?.target ?? shared.target ?? null)
  const [text, setText] = useState(shared.text)
  const [files, setFiles] = useState(shared.files)
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(shared.attempt)
  const frozen = busy || (!!attempt && !attempt.refused)
  const [error, setError] = useState<{ text: string; detail?: string; retry?: boolean } | null>(null)
  const uploaded = useRef(new Map<File, string>())
  const editor = useRef<HTMLDivElement>(null)

  const remove = (file: File) => {
    const at = files.indexOf(file)
    setFiles((list) => list.filter((f) => f !== file))
    store.notice('File removed', { label: 'Undo', run: () => setFiles((list) => (list.includes(file) ? list : list.toSpliced(at, 0, file))) })
  }
  const previews = useMemo(() => files.map((f) => (/^image\//.test(f.type) ? URL.createObjectURL(f) : null)), [files])
  useEffect(() => () => previews.forEach((u) => u && URL.revokeObjectURL(u)), [previews])

  const send = async () => {
    if (!target || busy || (!text.trim() && !files.length)) return
    const viewer = store.viewerGuard()
    const current = () => viewer() && shared.owner === sender() && editor.current?.isConnected && !editor.current.closest('[data-leaving]')
    // Another window or the worker can replace the cache without this dialog
    // closing. Check the saved attempt between requests, never holding the
    // cache lock over a network call (Cancel must still be able to retire it).
    const pending = async (item: Attempt) => {
      if (!current()) return false
      const info = await exclusive(SHARE_CACHE, async () => {
        if (await caches.has(SHARE_CACHE)) return metadata(await caches.open(SHARE_CACHE))
      })
      if (!current()) return false
      if (info?.id !== shared.id || info.owner !== shared.owner) throw new Taken('This share has been replaced.')
      if (info.attempt?.nonce !== item.nonce || info.attempt.refused) throw new Taken('This share is open in another window.')
      return true
    }
    setBusy(true)
    setError(null)
    let saved: Attempt | undefined
    try {
      // Commit the chosen subset and text before an upload or post can leave.
      saved = await exclusive(SHARE_CACHE, async () => {
        if (!(await caches.has(SHARE_CACHE))) throw new Taken('This share has already been closed.')
        const cache = await caches.open(SHARE_CACHE)
        const info = await metadata(cache)
        if (!current() || info?.id !== shared.id || shared.owner !== info.owner) throw new Taken('This share has been replaced.')
        if (info.attempt?.nonce !== attempt?.nonce || info.attempt?.refused !== attempt?.refused) throw new Taken('This share is open in another window.')
        if (attempt && !attempt.refused) return attempt
        const next = { target, text, indices: files.map((file) => shared.indices[shared.files.indexOf(file)]!), nonce: nonceNow() }
        await cache.put('/share/meta', Response.json({ ...info, attempt: next }))
        return next
      })
      if (!current()) return
      setAttempt(saved)
      for (const file of files) {
        if (uploaded.current.has(file)) continue
        if (!await pending(saved)) return
        uploaded.current.set(file, (await api.upload(file, file.name)).id)
      }
      if (!await pending(saved)) return
      await api.send(saved.target, { content: saved.text.trim(), attachmentIds: files.map((file) => uploaded.current.get(file)!), ...once(saved.nonce) })
      if (await pending(saved)) onSent(saved.target)
    } catch (e) {
      if (!current()) return
      // Only an explicit refusal releases the destination and payload. An
      // uncertain outcome still retries the same frozen request and nonce.
      if (saved && stands(e)) {
        const refused = { ...saved, refused: true }
        setAttempt(refused)
        uploaded.current.clear()
        await exclusive(SHARE_CACHE, async () => {
          if (!(await caches.has(SHARE_CACHE))) return
          const cache = await caches.open(SHARE_CACHE)
          const info = await metadata(cache)
          if (current() && info?.id === shared.id && info.owner === shared.owner && info.attempt?.nonce === refused.nonce) await cache.put('/share/meta', Response.json({ ...info, attempt: refused }))
        }).catch(() => store.fail('Keep this share open. Could not save the changed status.'))
      }
      const detail = e instanceof Error ? e.message : String(e)
      const reason = reasonFor(detail)
      setError(e instanceof Taken ? { text: detail } : { text: reason ? `Not sent: ${reason}` : 'Message not sent.', detail, retry: !stands(e) })
      setBusy(false)
    }
  }

  return (
    <Dialog
      title="Share to"
      heading="Share to…"
      className="share"
      // One whose answer never came stays that one send, word for word.
      onClose={() => onClose(frozen && attempt ? { ...shared, attempt } : { id: shared.id, owner: shared.owner, text, files, indices: files.map((_, i) => i), target })}
      footer={(close) => (
        <>
          <button type="button" className="button" onClick={close}>
            Cancel
          </button>
          <SendButton type="button" disabled={!target || busy || (!text.trim() && !files.length)} on={busy} failed={!!error} onClick={() => void send()} />
        </>
      )}
    >
      <DestinationPicker one picked={target ? [target] : []} disabled={frozen} onPick={setTarget} onGone={() => setTarget(null)} />
      <div ref={editor} className="share-message" {...focusHome}>
        {files.length > 0 && (
            <ul className="share-files" aria-label="Attachments" {...liveRows}>
              {files.map((f, i) => {
                const name = <>
                  {previews[i] ? <img src={previews[i]!} alt="" /> : <Icon name="file" size={16} />}
                  <span dir="auto" title={f.name}>{f.name}</span>
                </>
                const out = <button type="button" disabled={frozen} className="icon-button" aria-label={`Remove ${f.name}`} title="Remove Attachment" onClick={() => remove(f)}>
                  <Icon name="close" />
                </button>
                return <li key={shared.files.indexOf(f)} className="share-file" data-row-action="" aria-label={f.name}>
                  {desktop ? <>{name}{out}</> : <HoldRow className="share-attachment" label={`attachment ${i + 1}, ${f.name}`} title={f.name} actions={!frozen && [{ id: 'remove', label: 'Remove Attachment', quick: true, name: `Remove ${f.name}`, icon: 'close', tone: 'destructive', run: () => remove(f) }]}>{name}</HoldRow>}
                </li>
              })}
          </ul>
        )}
        <textarea dir="auto" value={text} readOnly={frozen} rows={3} placeholder="Add a message (optional)" aria-label="Message" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => {
          // The composer's rule: on a touch keyboard Enter is a new line and the button sends.
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !fits('(pointer: coarse)')) {
            e.preventDefault()
            void send()
          }
        }} />
      </div>
      {error && <FormError detail={error.detail} retry={error.retry ? () => void send() : undefined}>{error.text}</FormError>}
    </Dialog>
  )
}
