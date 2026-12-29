// Rename a thread with a suggested name. Only when an edition provides a suggester (and only for
// the hub owner): Rename then opens this dialog, its field filled with the name, and Suggest asks
// the edition's assistant for a better one. Without a suggester Rename stays the header's own
// field. One host in the app shell. A name the hub did not save is kept here, for both.

import { useEffect, useRef, useState } from 'react'
import { api, ApiError } from './api.ts'
import { Dialog } from './Dialog.tsx'
import { extensions, type RenameSuggester } from './extensions.tsx'
import { reasonFor, because, failureText } from './failure.ts'
import { keptAt } from './kept.ts'
import { goTo } from './layers.ts'
import { isHubOwner } from './perms.ts'
import { sessionActions } from './Sheet.tsx'
import { store } from './store.ts'
import { isCalledOff } from './writes.ts'
import { FormError } from './ErrorNote.tsx'
import { WaitLine, Waits } from './WaitRing.tsx'
import { fits } from './window-fits.ts'
import { cutTo } from '../../src/signs.ts'

// How long a suggestion may take before the dialog says there is none.
export const SUGGEST_MS = 50_000

// Typed names the hub did not save, by person and thread, until saved or cancelled. In memory only:
// signing out reloads the page, and they go with it.
const unsaved = (id: string) => keptAt<{ name: string; offered?: boolean }>(`thread-name:${id}`)
const saving = new Map<string, symbol>()
export const unsavedName = (id: string) => unsaved(id).get()?.name || undefined
/** The name to open the thread's field with by itself: once, then it waits there for him to choose Rename. */
export const offeredName = (id: string) => (unsaved(id).get()?.offered ? undefined : unsavedName(id))
export const nameOffered = (id: string) => { const kept = unsaved(id).get(); if (kept) kept.offered = true }
/** He edits a name given back to him: what is kept follows it. */
export const editUnsavedName = (id: string, name: string) => { const kept = unsaved(id).get(); if (kept) kept.name = name }
/** He closed the dialog without saying so: his name is there as he chooses Rename again, and is offered nowhere else. */
const keepTypedName = (id: string, name: string) => unsaved(id).set({ name, offered: true })
export const dropUnsavedName = (id: string) => unsaved(id).drop()

// The open chats' header fields, by thread: given a name that was not saved, and why, or told it is saved.
type Header = (name: string | null, why?: string) => void
const headers = new Map<string, Header>()
export function nameHeader(id: string, header: Header) {
  headers.set(id, header)
  return () => { if (headers.get(id) === header) headers.delete(id) }
}

// Save a typed name. Not saved: it is kept, and given back in the thread's own header, or, with that
// thread not open, said by the thread's name with the way back to it. `shown` is a dialog still open
// that says it itself and holds the name.
export async function saveName(id: string, title: string, name: string, save: () => Promise<unknown> = () => api.patchThread(id, { name }, title), shown?: (e: Error) => boolean) {
  const kept = unsaved(id), mine = Symbol()
  kept.drop()
  saving.set(kept.key, mine)
  try {
    await save()
    if (saving.get(kept.key) === mine && kept.mine()) headers.get(id)?.(null)
    return true
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e))
    if (isCalledOff(err)) return kept.mine() && store.fail(err), false
    // A later save of this thread's name decides.
    if (saving.get(kept.key) !== mine || shown?.(err)) return false
    kept.set({ name })
    if (!kept.mine()) return false
    // Refused: the hub's own sentence says why (permissions, a bad name). Unreached: the app's words.
    const why = (err instanceof ApiError && err.status > 0 ? err.message.trim() : reasonFor(err.message)) ?? ''
    const header = headers.get(id)
    if (header) header(name, `Thread not renamed. ${why}`.trim())
    else store.fail(`“${title}” not renamed. ${why}`.trim(), { action: { label: 'Open', run: () => sessionActions.openThread?.(id) } })
    return false
  } finally {
    if (saving.get(kept.key) === mine) saving.delete(kept.key)
  }
}

type Open = { id: string; title: string }
const host: { open?: (spec: Open) => void } = {}

export const renamer = (): RenameSuggester | null => (isHubOwner() ? (extensions.find((e) => e.renamer)?.renamer ?? null) : null)

// Rename `id`, now called `title`: in the dialog with a suggester, else in the chat header.
export function renameThread(id: string, title: string) {
  if (renamer() && host.open) host.open({ id, title })
  else if (sessionActions.rename) sessionActions.rename(id)
  else {
    // A phone's list with no chat under it: the thread's own chat takes it as it opens.
    sessionActions.pendingRename = id
    goTo(`#/c/${id}`)
  }
}

export function RenameHost() {
  const [spec, setSpec] = useState<Open | null>(null)
  useEffect(() => {
    host.open = setSpec
    return () => {
      host.open = undefined
    }
  }, [])
  const suggester = renamer()
  return spec && suggester ? <RenameDialog key={spec.id} spec={spec} suggester={suggester} onClose={() => setSpec(null)} /> : null
}

type Ask = { state: 'idle' } | { state: 'thinking' } | { state: 'suggested' } | { state: 'none'; note: string } | { state: 'error'; message: string }

function RenameDialog({ spec, suggester, onClose }: { spec: Open; suggester: RenameSuggester; onClose: () => void }) {
  const [name, setName] = useState(() => unsavedName(spec.id) ?? spec.title)
  const [ask, setAsk] = useState<Ask>({ state: 'idle' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const pending = useRef<AbortController | null>(null)
  const open = useRef(true)
  // Closing the dialog cancels a suggestion still on its way.
  useEffect(() => {
    open.current = true
    return () => {
      open.current = false
      pending.current?.abort()
    }
  }, [])
  // Cancel drops the name, unless its save is still out.
  const cancel = (away: boolean) => {
    if (!busy && away && name.trim() && name !== spec.title) keepTypedName(spec.id, name)
    else if (!busy) dropUnsavedName(spec.id)
    onClose()
  }

  const suggest = async () => {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    const timer = setTimeout(() => controller.abort(), SUGGEST_MS)
    setAsk({ state: 'thinking' })
    try {
      const answer = await Promise.race([
        suggester.suggestName(spec.id, controller.signal),
        new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })),
      ])
      if (pending.current !== controller) return
      const suggested = answer?.name?.trim()
      if (suggested) {
        setName(cutTo(suggested, 100))
        setAsk({ state: 'suggested' })
        // On a touch screen the keyboard is his to call: it would come up seconds after his press, under the finger on Save.
        if (!fits('(pointer: coarse)')) field.current?.focus()
      } else setAsk({ state: 'none', note: answer?.note?.trim() || 'No suggestion' })
    } catch (e) {
      if (pending.current !== controller) return
      if (controller.signal.aborted) setAsk({ state: 'none', note: 'No suggestion' })
      else setAsk({ state: 'error', message: because('No name was suggested.', e) })
    } finally {
      clearTimeout(timer)
      if (pending.current === controller) pending.current = null
    }
  }

  const save = async (close: () => void) => {
    const next = name.trim()
    if (!next || next === spec.title) return close()
    setBusy(true)
    setError(null)
    const apply = suggester.applyName && (async () => suggester.applyName!(spec.id, next))
    const saved = await saveName(spec.id, spec.title, next, apply, (e) => {
      if (open.current) setError(failureText(e, 'The thread was not renamed.'))
      return open.current
    })
    if (saved) close()
    else setBusy(false)
  }

  return (
    <Dialog
      title="Rename thread"
      className="rename-thread"
      onClose={cancel}
      onSubmit={(close) => void save(close)}
      footer={(close) => (
        <>
          <button type="button" className="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="button success" disabled={busy || !name.trim()}>
            <Waits on={busy} failed={!!error}>Save</Waits>
          </button>
        </>
      )}
    >
      <label className="field">
        <span className="field-label">Thread Name</span>
        <span className="rename-row">
          <input dir="auto" ref={field} value={name} enterKeyHint="done" maxLength={100} autoFocus onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value)} />
          <button type="button" className="button" disabled={ask.state === 'thinking'} onClick={() => void suggest()}>
            Suggest
          </button>
        </span>
      </label>
      <div className="rename-ask" aria-live="polite">
        {ask.state === 'thinking' && (
          <span className="field-description">
            <WaitLine>{suggester.name} is thinking</WaitLine>
          </span>
        )}
        {ask.state === 'suggested' && <span className="field-description">Suggested by {suggester.name}. Edit it or save.</span>}
        {ask.state === 'none' && <span className="field-description">{ask.note}</span>}
        {ask.state === 'error' && <FormError>{ask.message}</FormError>}
      </div>
      <FormError>{error}</FormError>
    </Dialog>
  )
}
