// App downloads on iOS need a visible destination. Use the system sheet with
// the actual attachment, never an internal address or a public copy of it.
import { fetchFile } from './api.ts'
import { useEffect, useState } from 'react'
import { Dialog } from './Dialog.tsx'
import { lets } from './guests/view.ts'
import { appCan, invoke, invokeNews, iosApp, native } from './native.ts'
import { handToApp } from './outside.ts'
import { showCopyResult } from './clipboard.tsx'
import { grantGuard, store, useAccessScope } from './store.ts'
import { room } from './service-words.ts'
import { inSentence } from './direction.ts'

export function attachmentPath(url: string) {
  const at = new URL(url, location.href)
  if (at.protocol !== location.protocol || at.host !== location.host || at.username || at.password || !at.pathname.startsWith('/attachments/')) return null
  if (!/^\/attachments\/\d+\/[^/]+$/.test(at.pathname)) return null
  // A preview can carry sizing hints. Export the original, passing only a
  // complete attachment signature. The app also authenticates the request.
  const ex = at.searchParams.get('ex'), hm = at.searchParams.get('hm')
  return at.pathname + (ex && hm && /^[a-f0-9]+$/i.test(ex) && /^[a-f0-9]+$/i.test(hm) ? `?ex=${ex}&hm=${hm}` : '')
}

const nameIn = (url: string) => {
  try { return decodeURIComponent(new URL(url).pathname.split('/').at(-1)!) } catch { return '' }
}

type Ready = { file: File; valid: () => boolean; copy: boolean }

// Previews and exports request the whole original. A successful HTTP range
// is not a whole file. Content-Length counts encoded bytes when compressed.
export function originalProblem(response: Response, received?: number, allowEmpty = false) {
  if (response.status === 401 || response.status === 403) return 'You do not have access to this file.'
  if (response.status === 404 || response.status === 410) return 'This file is unavailable.'
  if (!response.ok) return 'Could not load this file. Try again.'
  const length = response.headers.get('content-length')
  const mismatch = received !== undefined && length !== null && !response.headers.has('content-encoding') && received !== Number(length)
  if (response.status !== 200 || response.headers.has('content-range') || mismatch || (!allowEmpty && received === 0)) {
    return 'This file is incomplete.'
  }
}

let offer: ((ready: Ready | null) => void) | undefined
let loading: { request: AbortController; valid: () => boolean } | undefined
const failed = () => showCopyResult(false, 'Could not share this file. Try again.')
const tooLarge = () => showCopyResult(false, 'This app saves files up to 64 MB. Save this one on a computer.')
const cancelled = (e: unknown) => e === 'cancelled' || (e instanceof DOMException && e.name === 'AbortError')

async function share(ready: Ready, retry: boolean) {
  if (!ready.valid()) return
  try {
    await navigator.share({ files: [ready.file] })
  } catch (e) {
    if (cancelled(e) || !ready.valid()) return
    if (retry && e instanceof DOMException && e.name === 'NotAllowedError' && offer) offer(ready)
    else failed()
  }
}

/** A file on its way to this iPhone or iPad. */
type Coming = { name: string; got: number; total: number; stop: () => void }
let shows: ((coming: Coming | null) => void) | undefined

// The app writes the file to its disk as it arrives and opens the share sheet with it: none of it is held here.
async function stream(path: string, name: string, request: AbortController, valid: () => boolean) {
  const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  const end = () => void invoke('export_cancel', { token }).catch(() => {})
  const stop = () => request.abort()
  let at = { got: 0, total: 0 }
  // One that is there in a moment needs no word of it.
  let slow = false
  const show = () => { if (slow && valid()) shows?.({ name, ...at, stop }) }
  const timer = window.setTimeout(() => { slow = true; show() }, SAVING_MS)
  request.signal.addEventListener('abort', end)
  try {
    await invokeNews<typeof at>('export_file', { path, token }, (news) => {
      at = news
      if (valid()) show()
      else { stop(); end() }
    })
  } catch (e) {
    if (!valid() || cancelled(e)) return
    const why = e === 'full' ? `This device has too little free space${at.total ? `: the file is ${room(at.total)}` : ''}.` : UNSAVED[String(e)] ?? 'Try again.'
    showCopyResult(false, `${name} was not saved. ${why}`)
  } finally {
    window.clearTimeout(timer)
    request.signal.removeEventListener('abort', end)
    shows?.(null)
  }
}

async function prepare(path: string, name: string, copyCurrent?: () => boolean, source?: HTMLElement) {
  // The fallback belongs to the original clipboard press. A newer copy can
  // replace it while its file is still loading, even before abort takes effect.
  if (loading?.valid()) return
  loading?.request.abort()
  const request = new AbortController()
  const granted = grantGuard(), viewer = store.viewerGuard()
  // A copy from what is on screen lasts while that stays on screen: an access check keeps it, a
  // settled loss takes it away (useAccessScope). A copy attempt (copyCurrent) judges its own
  // source the same way; with neither, any access change ends it.
  const valid = () => !request.signal.aborted && viewer() && (source ? source.isConnected : copyCurrent ? copyCurrent() : granted())
  loading = { request, valid }
  const copy = Boolean(copyCurrent)
  try {
    if (appCan('export-file') && lets('export_file') && !copy) return await stream(path, name, request, valid)
    if (!navigator.share) return failed()
    const response = await fetchFile(path, { signal: request.signal, redirect: 'error' })
    if (!valid()) return
    const problem = originalProblem(response, response.body ? undefined : 0)
    if (problem) return showCopyResult(false, problem)
    // An older app does not stream. Bound the in-memory fallback.
    const limit = 64 * 1024 * 1024
    if (!response.body) throw new Error()
    // Known before a byte of it is taken: the request ends with it.
    if (Number(response.headers.get('content-length')) > limit) { request.abort(); return tooLarge() }
    const reader = response.body.getReader()
    const chunks: Uint8Array<ArrayBuffer>[] = []
    let size = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (!valid()) { await reader.cancel(); return }
      if ((size += value.length) > limit) { await reader.cancel(); return tooLarge() }
      chunks.push(value)
    }
    if (!valid()) return
    const incomplete = originalProblem(response, size)
    if (incomplete) return showCopyResult(false, `${incomplete} Try again.`)
    const type = response.headers.get('content-type')?.split(';')[0] ?? ''
    const file = new File(chunks, name.replace(/[\\/]/g, '_') || 'attachment', { type })
    if (navigator.canShare && !navigator.canShare({ files: [file] })) return failed()
    const ready = { file, valid, copy }
    // A slow fetch may have outlived WebKit's transient activation. A fresh
    // tap uses the bytes already fetched, with no second network round trip.
    if (copy || navigator.userActivation?.isActive === false) offer?.(ready)
    else await share(ready, true)
  } catch (e) {
    if (valid() && !cancelled(e)) {
      if (e instanceof TypeError) showCopyResult(false, 'Could not load this file. Try again.')
      else failed()
    }
  } finally {
    if (loading?.request === request) loading = undefined
  }
}

export function exportFile(url: string, name: string, copyCurrent?: () => boolean, source?: HTMLElement) {
  if (!iosApp()) return false
  const path = attachmentPath(url)
  if (!path) return false
  if (!source || source.isConnected) void prepare(path, name, copyCurrent, source)
  return true
}

/** A file this page made itself, a recording not sent: its address is a `blob:`, which the web view saves where he finds it
 *  nowhere and lets no request read. So its bytes go to the share sheet as they are. False elsewhere: a download does. */
export function exportOwn(from: Blob, name: string, source?: HTMLElement) {
  if (!iosApp()) return false
  const viewer = store.viewerGuard(), valid = () => viewer() && (!source || source.isConnected)
  const file = new File([from], name, { type: from.type.split(';')[0] })
  if (!navigator.share || (navigator.canShare && !navigator.canShare({ files: [file] }))) failed()
  else void share({ file, valid, copy: false }, true)
  return true
}

/** In an app, saves a file of the hub its way: the share sheet on an iPhone or iPad, Downloads on a computer. False: the
 *  browser's own download has it (a browser, or a file that is not the hub's). */
export function saveInApp(url: string, name: string, source?: HTMLElement) {
  if (!native || iosApp()) return exportFile(url, name, undefined, source)
  const path = attachmentPath(url)
  if (!path) return false
  handToApp(path)
  if (appCan('saves')) return true
  // An older app says nothing of a file it could not get, so the page asks for its first byte and says it. Not in the moment of
  // the press: on Windows every request made with a new window fails, and a file that was saved was said not to be.
  window.setTimeout(() => void fetch(path, { headers: { range: 'bytes=0-0' } }).then((r) => {
    void r.body?.cancel()
    // An empty file has no first byte.
    if (!r.ok && r.status !== 416) showCopyResult(false, `The file was not saved. ${originalProblem(r)}`)
  }, () => showCopyResult(false, 'The file was not saved. Could not load this file. Try again.')), 300)
  return true
}

/** What the app says of a file it saves, on a computer. `id` holds the words of one file together. */
type Save = { id: number; name: string } & ({ state: 'saving' } | { state: 'saved'; folder: string } | { state: 'failed'; why: string })
const UNSAVED: Record<string, string> = {
  gone: 'This file is unavailable.',
  hub: 'The hub could not be reached. Try again.',
  full: 'There is no room left on this computer.',
  folder: 'Your Downloads folder cannot be written to.',
}
// A file that is there in a moment is said once, where it is; one that takes longer is said to be on its way.
const SAVING_MS = 1000

export function MediaExport() {
  const [ready, setReady] = useState<Ready | null>(null)
  const [coming, setComing] = useState<Coming | null>(null)
  // A confirmation can be open when a live edit removes its source. Check
  // again on tap as well: removal can precede the observer notification.
  useEffect(() => {
    if (!ready) return
    const dismiss = () => { if (!ready.valid()) setReady(old => old === ready ? null : old) }
    const observer = new MutationObserver(dismiss)
    observer.observe(document.body, { childList: true, subtree: true })
    dismiss()
    return () => observer.disconnect()
  }, [ready])
  // Another account retires an offered file; an access check that keeps access does not.
  const scope = useAccessScope()
  useEffect(() => {
    if (!native) return
    offer = setReady
    shows = setComing
    // A file's name is a link to a window of its own, which an app has none of: it gives the file as Download does.
    const download = (e: MouseEvent) => {
      const a = e.target instanceof Element && e.target.closest<HTMLAnchorElement>('a[download], a[target="_blank"]')
      if (a && e.isTrusted && !e.defaultPrevented && saveInApp(a.href, a.download || nameIn(a.href), a)) e.preventDefault()
    }
    document.addEventListener('click', download, true)
    return () => {
      document.removeEventListener('click', download, true)
      loading?.request.abort()
      loading = undefined
      offer = undefined
      shows = undefined
      setReady(null)
      setComing(null)
    }
  }, [scope])
  useEffect(() => {
    if (!native) return
    const going = new Map<number, number>()
    const hear = (e: Event) => {
      const save = (e as CustomEvent<Save>).detail
      window.clearTimeout(going.get(save.id))
      going.delete(save.id)
      if (save.state === 'saving') going.set(save.id, window.setTimeout(() => store.notice(`Saving ${save.name}`, undefined, { pill: true, going: true }), SAVING_MS))
      else if (save.state === 'saved') showCopyResult(true, `${save.name} is in ${save.folder}`)
      else showCopyResult(false, `${save.name} was not saved. ${UNSAVED[save.why] ?? 'Try again.'}`)
    }
    window.addEventListener('vocorum:save', hear)
    return () => { window.removeEventListener('vocorum:save', hear); for (const t of going.values()) window.clearTimeout(t) }
  }, [])
  if (coming) {
    const { name, got, total, stop } = coming
    return <Dialog layer="media-export" title={`Saving ${inSentence(name)}`} onClose={stop} footer={(close) => <button className="button" onClick={close}>Cancel</button>}>
      {total ? `${room(got)} of ${room(total)}` : 'Asking your hub for it'}
      <div className="job-track" role="progressbar" aria-label={`Saving ${name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={total ? Math.round(got / total * 100) : 0}><i style={{ width: `${total ? got / total * 100 : 0}%` }} /></div>
    </Dialog>
  }
  if (!ready?.valid()) return null
  return <Dialog layer="media-export" title={ready.copy ? 'Copy Image' : 'Save to device'} onClose={() => setReady(null)}
    footer={<button className="button" onClick={() => { setReady(null); void share(ready, false) }}>Open share sheet</button>}>
    {ready.copy ? 'Direct copy was unavailable. Choose Copy in the share sheet.' : 'Choose Save Image or Save to Files in the share sheet.'}
  </Dialog>
}
