// "Share to…": what another app shared through the share sheet. The service worker keeps
// the shared text and files on this device (Cache Storage) until Send uploads them to the
// picked channel, thread or DM; Cancel deletes them. Rows match the quick switcher's.

import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from './api.ts'
import { useDestinations } from './destinations.ts'
import { Dialog } from './Dialog.tsx'
import { HoldRow } from './HoldRow.tsx'
import { focusHome, liveRows } from './live-rows.ts'
import { useDesktop } from './viewport.ts'
import { Icon } from './icons.tsx'
import { channelIcon } from './perms.ts'
import { store } from './store.ts'
import { ErrorNote, reasonFor } from './ErrorNote.tsx'
import { exclusive, nonceNow, once, sender, stands } from './outbox.ts'
import { Waits } from './WaitRing.tsx'

const SHARE_CACHE = 'vocorum-share'

type Attempt = { nonce: string; target: string; text: string; indices: number[]; refused?: boolean }
type Meta = { id?: string; owner?: string; title?: string; text?: string; url?: string; files?: number; attempt?: Attempt }
export type Shared = { id: string; owner: string; text: string; files: File[]; indices: number[]; attempt?: Attempt }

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

// The share is no longer this dialog's to send, in words for him.
class Taken extends Error {}

export function ShareDialog({ shared, onSent, onClose }: { shared: Shared; onSent: (channelId: string) => void; onClose: () => void }) {
  const desktop = useDesktop()
  const [query, setQuery] = useState('')
  const rows = useDestinations(query)
  const servers = store.guilds().length > 1
  const [target, setTarget] = useState<string | null>(shared.attempt?.target ?? null)
  const [text, setText] = useState(shared.text)
  const [files, setFiles] = useState(shared.files)
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(shared.attempt)
  const frozen = busy || (!!attempt && !attempt.refused)
  const [error, setError] = useState<{ text: string; detail?: string; retry?: boolean } | null>(null)
  const uploaded = useRef(new Map<File, string>())
  const editor = useRef<HTMLDivElement>(null)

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
      flat
      onClose={onClose}
      footer={(close) => (
        <>
          <button type="button" className="button medium" onClick={close}>
            Cancel
          </button>
          <button type="button" className="button medium success" disabled={!target || busy || (!text.trim() && !files.length)} onClick={() => void send()}>
            <Waits on={busy} failed={!!error}>Send</Waits>
          </button>
        </>
      )}
    >
      <div className="share-search">
        <Icon name="search" size={16} />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" aria-label="Search channels and DMs" spellCheck={false} />
      </div>
      <div className="switcher-list share-list" role="listbox" aria-label="Destinations">
        {rows.map((r) => (
          <button key={r.channel.id} role="option" disabled={frozen} aria-selected={target === r.channel.id} className={`switcher-item${target === r.channel.id ? ' picked' : ''}${r.unread ? ' unread' : ''}`} onClick={() => setTarget(r.channel.id)} onDoubleClick={() => void send()}>
            <Icon name={r.dm ? 'at' : r.thread ? 'thread' : channelIcon(r.channel)} size={16} />
            <span className="switcher-label">{r.label}</span>
            {/* As in Forward: the name whole, and where it is in the room that is left. */}
            <span className="switcher-sub">{r.dm ? 'Direct message' : [r.parent, servers && r.server].filter(Boolean).join(' · ')}</span>
            {target === r.channel.id && <Icon name="check" size={16} />}
          </button>
        ))}
        {rows.length === 0 && <div className="switcher-empty">Nothing matches.</div>}
      </div>
      <div ref={editor} className="share-message" {...focusHome}>
        {files.length > 0 && (
            <ul className="share-files" aria-label="Attachments" {...liveRows}>
              {files.map((f, i) => {
                const name = <>
                  {previews[i] ? <img src={previews[i]!} alt="" /> : <Icon name="file" size={16} />}
                  <span title={f.name}>{f.name}</span>
                </>
                const remove = <button type="button" disabled={frozen} className="icon-button" aria-label={`Remove ${f.name}`} title="Remove Attachment" onClick={() => setFiles(list => list.filter(file => file !== f))}>
                  <Icon name="close" size={14} />
                </button>
                return <li key={shared.files.indexOf(f)} className="share-file" data-row-action="" aria-label={f.name}>
                  {desktop ? <>{name}{remove}</> : <HoldRow className="share-attachment" label={`attachment ${i + 1}, ${f.name}`} title={f.name} actions={!frozen && [{ id: 'remove', label: 'Remove Attachment', quick: true, name: `Remove ${f.name}`, icon: 'close', tone: 'destructive', run: () => setFiles(list => list.filter(file => file !== f)) }]}>{name}</HoldRow>}
                </li>
              })}
          </ul>
        )}
        <textarea value={text} readOnly={frozen} rows={3} placeholder="Add a message (optional)" aria-label="Message" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => {
          // The composer's rule: on a touch keyboard Enter is a new line and the button sends.
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !window.matchMedia('(pointer: coarse)').matches) {
            e.preventDefault()
            void send()
          }
        }} />
      </div>
      {error && <ErrorNote className="share-error" detail={error.detail} retry={error.retry ? () => void send() : undefined}>{error.text}</ErrorNote>}
    </Dialog>
  )
}
