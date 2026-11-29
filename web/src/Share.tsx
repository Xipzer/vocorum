// "Share to…": what another app shared through the share sheet. The service worker keeps
// the shared text and files on this device (Cache Storage) until Send uploads them to the
// picked channel, thread or DM; Cancel deletes them. Rows match the quick switcher's.

import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from './api.ts'
import { useDestinations } from './destinations.ts'
import { Dialog } from './Dialog.tsx'
import { Icon } from './icons.tsx'
import { store } from './store.ts'

const SHARE_CACHE = 'vocorum-share'
const LIMIT = 2000

export type Shared = { text: string; files: File[] }

// A page shared from a browser is a title and a URL; a note is text that may hold the URL.
function sharedText(meta: { title?: string; text?: string; url?: string }) {
  const text = meta.text?.trim() ?? ''
  const url = meta.url?.trim() ?? ''
  const lines = [text ? '' : (meta.title?.trim() ?? ''), text, url && !text.includes(url) ? url : '']
  return lines.filter(Boolean).join('\n')
}

export async function readShare(): Promise<Shared | null> {
  // Asked on every boot: opening a cache that is not there would create it.
  if (!('caches' in window) || !(await caches.has(SHARE_CACHE))) return null
  const cache = await caches.open(SHARE_CACHE)
  const meta = await cache.match('/share/meta')
  if (!meta) return null
  const info = (await meta.json()) as { title?: string; text?: string; url?: string; files?: number }
  const files: File[] = []
  for (let i = 0; i < (info.files ?? 0); i++) {
    const hit = await cache.match(`/share/file/${i}`)
    if (hit) files.push(new File([await hit.blob()], decodeURIComponent(hit.headers.get('x-name') ?? `file-${i + 1}`), { type: hit.headers.get('content-type') ?? '' }))
  }
  return { text: sharedText(info), files }
}

export const discardShare = () => ('caches' in window ? caches.delete(SHARE_CACHE).then(() => undefined) : Promise.resolve())

export function ShareDialog({ shared, onSent, onClose }: { shared: Shared; onSent: (channelId: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState('')
  const rows = useDestinations(query)
  const servers = store.guilds().length > 1
  const [target, setTarget] = useState<string | null>(null)
  const [text, setText] = useState(shared.text)
  const [files, setFiles] = useState(shared.files)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const uploaded = useRef(new Map<File, string>())

  const previews = useMemo(() => files.map((f) => (/^image\//.test(f.type) ? URL.createObjectURL(f) : null)), [files])
  useEffect(() => () => previews.forEach((u) => u && URL.revokeObjectURL(u)), [previews])

  const long = text.length > LIMIT
  const send = async () => {
    if (!target || busy || long || (!text.trim() && !files.length)) return
    setBusy(true)
    setError(null)
    try {
      for (const file of files) if (!uploaded.current.has(file)) uploaded.current.set(file, (await api.upload(file, file.name)).id)
      await api.send(target, { content: text.trim(), attachmentIds: files.map((file) => uploaded.current.get(file)!) })
      onSent(target)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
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
          <button type="button" className="button medium primary" disabled={!target || busy || long || (!text.trim() && !files.length)} onClick={() => void send()}>
            {busy ? 'Sending…' : 'Send'}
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
          <button key={r.channel.id} role="option" aria-selected={target === r.channel.id} className={`switcher-item${target === r.channel.id ? ' picked' : ''}${r.unread ? ' unread' : ''}`} onClick={() => setTarget(r.channel.id)} onDoubleClick={() => void send()}>
            <Icon name={r.dm ? 'at' : r.thread ? 'thread' : 'hash'} size={16} />
            <span className="switcher-label">{r.label}</span>
            {r.parent && <span className="switcher-sub">{r.parent}</span>}
            <span className="switcher-gap" />
            {(r.dm || servers) && <span className="switcher-side">{r.dm ? 'Direct message' : r.server}</span>}
            {target === r.channel.id && <Icon name="check" size={16} />}
          </button>
        ))}
        {rows.length === 0 && <div className="switcher-empty">Nothing matches.</div>}
      </div>
      <div className="share-message">
        {files.length > 0 && (
          <ul className="share-files" aria-label="Attachments">
            {files.map((f, i) => (
              <li key={`${i}${f.name}`} className="share-file" aria-label={f.name}>
                {previews[i] ? <img src={previews[i]!} alt="" /> : <Icon name="file" size={16} />}
                <span title={f.name}>{f.name}</span>
                <button type="button" className="icon-button" aria-label={`Remove ${f.name}`} title="Remove attachment" onClick={() => setFiles(files.filter((_, n) => n !== i))}>
                  <Icon name="close" size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <textarea value={text} rows={3} placeholder="Add a message (optional)" aria-label="Message" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => {
          // The composer's rule: on a touch keyboard Enter is a new line and the button sends.
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !window.matchMedia('(pointer: coarse)').matches) {
            e.preventDefault()
            void send()
          }
        }} />
        {long && <span className="share-count num">{LIMIT - text.length}</span>}
      </div>
      {error && <div className="error share-error">{error}</div>}
    </Dialog>
  )
}
