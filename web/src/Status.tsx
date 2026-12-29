// Your status, as Discord's: Online, Idle, Do Not Disturb and Invisible, picked from the
// user panel, and a custom status that clears itself after a while.

import { useEffect, useRef, useState } from 'react'
import type { ChosenStatus, CustomStatus, HubState, Presence, PresenceStatus } from './api.ts'
import { Dialog } from './Dialog.tsx'
import { Icon } from './icons.tsx'
import { store } from './store.ts'
import { focusHome } from './live-rows.ts'
import { FormError } from './ErrorNote.tsx'
import { failureText } from './failure.ts'
import { Waits } from './WaitRing.tsx'
import { inSentence } from './direction.ts'
import { hubNow } from './hub-clock.ts'

export const STATUS_TEXT: Record<PresenceStatus, string> = { online: 'Online', idle: 'Idle', dnd: 'Do Not Disturb', invisible: 'Invisible', offline: 'Offline' }
export const STATUS_SUB: Partial<Record<ChosenStatus, string>> = { dnd: 'You will not receive desktop notifications', invisible: 'You will appear offline' }

export const liveCustom = (c: CustomStatus | null | undefined, now = hubNow()) => (c && (c.expires_at === null || c.expires_at > now) ? c : null)

// What you look like to yourself: the status you chose, Online turning Idle when away.
// `own` is the viewer's presence as the hub has it (usePresence, or store.presences).
export function ownStatus(state: HubState, own: Presence | undefined): PresenceStatus {
  const chosen = state.user_status?.status ?? 'online'
  return chosen !== 'online' ? chosen : (own?.status ?? 'online')
}

const MINUTE = 60_000
const CLEAR_AFTER: Array<{ label: string; at: () => number | null }> = [
  { label: 'Today', at: () => new Date().setHours(24, 0, 0, 0) },
  { label: '4 hours', at: () => hubNow() + 240 * MINUTE },
  { label: '1 hour', at: () => hubNow() + 60 * MINUTE },
  { label: '30 minutes', at: () => hubNow() + 30 * MINUTE },
  { label: "Don't clear", at: () => null },
]

export function StatusItems({ state, onDone, onCustom }: { state: HubState; onDone: () => void; onCustom: () => void }) {
  const chosen = state.user_status?.status ?? 'online'
  const custom = liveCustom(state.user_status?.custom_status)
  const pick = (status: ChosenStatus) => {
    onDone()
    void store.setUserStatus({ status }).catch(store.failed)
  }
  return (
    <>
      {(['online', 'idle', 'dnd', 'invisible'] as const).map((s) => (
        <button key={s} className="menu-item status-item" role="menuitemradio" aria-checked={chosen === s} onClick={() => pick(s)}>
          <i className={`status-icon ${s}`} />
          <span className="status-item-text">
            {STATUS_TEXT[s]}
            {STATUS_SUB[s] && <small>{STATUS_SUB[s]}</small>}
          </span>
        </button>
      ))}
      <div className="menu-rule" />
      <div className="status-custom" {...focusHome} data-row-action="">
        <button className="menu-item" role="menuitem" onClick={() => (onDone(), onCustom())}>
          <Icon name="smile" size={20} />
          <span className="status-item-text" dir="auto">{custom ? custom.text : 'Set Custom Status'}</span>
        </button>
        {custom && (
          <button className="icon-button" aria-label="Clear Custom Status" title="Clear Custom Status" onClick={() => void store.setUserStatus({ custom_status: null }).catch(store.failed)}>
            <Icon name="close" />
          </button>
        )}
      </div>
    </>
  )
}

const interruptedStatus = new Map<string, { text: string; after: number }>()

export function CustomStatusModal({ state, onClose }: { state: HubState; onClose: () => void }) {
  const current = liveCustom(state.user_status?.custom_status)
  const me = state.users.find((u) => u.id === state.me.id)
  const viewer = store.settingsViewer()
  const [text, setText] = useState(() => interruptedStatus.get(viewer)?.text ?? current?.text ?? '')
  const [after, setAfter] = useState(() => interruptedStatus.get(viewer)?.after ?? (current && current.expires_at === null ? CLEAR_AFTER.length - 1 : 0))
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const edits = useRef(interruptedStatus.has(viewer) ? 1 : 0)
  const latest = useRef({ text, after })
  if (latest.current.text !== text || latest.current.after !== after) latest.current = { text, after }
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    interruptedStatus.delete(viewer)
    return () => {
      mounted.current = false
      // Back can dismiss the editor before a refused save comes back. Only
      // explicit Cancel or an acknowledgement discards an edited status.
      if (edits.current) interruptedStatus.set(viewer, latest.current)
    }
  }, [viewer])
  const save = async (close: () => void) => {
    if (saving || store.settingsViewer() !== viewer) return
    const submitted = edits.current
    const draft = latest.current
    setSaving(true)
    setError(null)
    try {
      await store.setUserStatus({ custom_status: text.trim() ? { text: text.trim(), expires_at: CLEAR_AFTER[after]!.at() } : null })
      if (interruptedStatus.get(viewer) === draft) interruptedStatus.delete(viewer)
      if (mounted.current && edits.current === submitted) {
        edits.current = 0
        close()
      }
    } catch (e) {
      if (mounted.current) setError(failureText(e, 'Your status was not saved.'))
      else if (store.settingsViewer() === viewer) store.failed(e)
    } finally {
      setSaving(false)
    }
  }
  return (
    <Dialog
      title="Set Custom Status"
      onClose={onClose}
      onSubmit={(close) => void save(close)}
      footer={(close) => (
        <>
          <button type="button" className="button" onClick={() => { edits.current = 0; close() }}>
            Cancel
          </button>
          <button type="submit" className="button success" disabled={saving}>
            <Waits on={saving} failed={!!error}>Save</Waits>
          </button>
        </>
      )}
    >
      <label className="field">
        <span className="field-label">What's cookin', {inSentence(me?.global_name ?? me?.username ?? 'you')}?</span>
        <input dir="auto" value={text} maxLength={128} autoFocus placeholder="Support has arrived!" onChange={(e) => { edits.current++; setText(e.target.value) }} />
      </label>
      <label className="field">
        <span className="field-label">Clear after</span>
        <select value={after} onChange={(e) => { edits.current++; setAfter(Number(e.target.value)) }}>
          {CLEAR_AFTER.map((c, i) => (
            <option key={c.label} value={i}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      <FormError>{error}</FormError>
    </Dialog>
  )
}
