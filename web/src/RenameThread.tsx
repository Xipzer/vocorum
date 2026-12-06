// Rename a thread with a suggested name. Only when an edition provides a suggester (and only for
// the hub owner): Rename then opens this dialog, its field filled with the name, and Suggest asks
// the edition's assistant for a better one. Without a suggester Rename stays the header's own
// field. One host in the app shell.

import { useEffect, useRef, useState } from 'react'
import { api } from './api.ts'
import { Dialog } from './Dialog.tsx'
import { extensions, type RenameSuggester } from './extensions.tsx'
import { isHubOwner } from './perms.ts'
import { sessionActions } from './Sheet.tsx'

// How long a suggestion may take before the dialog says there is none.
export const SUGGEST_MS = 50_000

type Open = { id: string; title: string }
const host: { open?: (spec: Open) => void } = {}

export const renamer = (): RenameSuggester | null => (isHubOwner() ? (extensions.find((e) => e.renamer)?.renamer ?? null) : null)

// Rename `id`, now called `title`: in the dialog with a suggester, else in the chat header.
export function renameThread(id: string, title: string) {
  if (renamer() && host.open) host.open({ id, title })
  else sessionActions.rename?.(id)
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
  const [name, setName] = useState(spec.title)
  const [ask, setAsk] = useState<Ask>({ state: 'idle' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const pending = useRef<AbortController | null>(null)
  // Closing the dialog cancels a suggestion still on its way.
  useEffect(() => () => pending.current?.abort(), [])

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
        setName(suggested.slice(0, 100))
        setAsk({ state: 'suggested' })
        field.current?.focus()
      } else setAsk({ state: 'none', note: answer?.note?.trim() || 'No suggestion' })
    } catch (e) {
      if (pending.current !== controller) return
      if (controller.signal.aborted) setAsk({ state: 'none', note: 'No suggestion' })
      else setAsk({ state: 'error', message: e instanceof Error ? e.message : String(e) })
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
    try {
      if (suggester.applyName) await suggester.applyName(spec.id, next)
      else await api.patchThread(spec.id, { name: next })
      close()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }

  return (
    <Dialog
      title="Rename thread"
      className="rename-thread"
      onClose={onClose}
      onSubmit={(close) => void save(close)}
      footer={(close) => (
        <>
          <button type="button" className="button medium" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="button medium success" disabled={busy || !name.trim()}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </>
      )}
    >
      <label className="field">
        <span className="field-label">Thread name</span>
        <span className="rename-row">
          <input ref={field} value={name} maxLength={100} autoFocus onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value)} />
          <button type="button" className="button medium" disabled={ask.state === 'thinking'} onClick={() => void suggest()}>
            Suggest
          </button>
        </span>
      </label>
      <div className="rename-ask" aria-live="polite">
        {ask.state === 'thinking' && (
          <span className="field-description">
            <i className="rename-spinner" aria-hidden="true" />
            {suggester.name} is thinking…
          </span>
        )}
        {ask.state === 'suggested' && <span className="field-description">Suggested by {suggester.name}. Edit it or save.</span>}
        {ask.state === 'none' && <span className="field-description">{ask.note}</span>}
        {ask.state === 'error' && <span className="error">Could not get a suggestion: {ask.message}</span>}
      </div>
      {error && <div className="error">{error}</div>}
    </Dialog>
  )
}
