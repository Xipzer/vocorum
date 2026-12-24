// A key's monthly limit (docs/plan-usage.md): one amount, typed once. It is only shown beside what was spent.

import { useRef, useState } from 'react'
import { call } from './api.ts'
import { Dialog } from './Dialog.tsx'
import { FormError } from './ErrorNote.tsx'
import { failureText } from './failure.ts'
import type { PlanAccount } from './plans.ts'
import { store } from './store.ts'
import { Waits } from './WaitRing.tsx'

export const canLimitKeys = () => store.data.state?.hub_owner === true && !!store.data.state.features?.includes('key-limit')

const MOST = 1_000_000
/** Dollars as a person types them: "25", "$25.50", "1,000", "12,5". Null when it is not an amount. */
export function dollars(typed: string): number | null {
  const plain = typed.replace(/[\s$]/g, '')
  const text = /^[1-9]\d{0,2}(,\d{3})+(\.\d*)?$/.test(plain) ? plain.replaceAll(',', '') : plain.replace(',', '.')
  if (!/^(\d+\.?\d{0,2}|\.\d{1,2})$/.test(text)) return null
  const n = Number(text)
  return n > 0 && n <= MOST ? n : null
}

export function KeyLimit({ account, name, limit, onClose }: { account: PlanAccount; name: string; limit?: number; onClose: () => void }) {
  const [typed, setTyped] = useState(limit === undefined ? '' : String(limit))
  const [saving, setSaving] = useState<'save' | 'remove' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const out = useRef(false)
  const amount = dollars(typed)

  const put = async (month: number | null, close: () => void) => {
    if (out.current) return
    if (month === (limit ?? null)) return close()
    out.current = true
    setSaving(month === null ? 'remove' : 'save')
    setError(null)
    try {
      await call(`/client/usage/plans/${encodeURIComponent(account.id)}/limit`, { method: 'PUT', json: { month } })
      close()
    } catch (e) {
      setError(failureText(e, 'The limit was not saved.'))
      setSaving(null)
    } finally {
      out.current = false
    }
  }

  return (
    <Dialog
      title="Monthly limit"
      sub={name}
      className="key-limit"
      onClose={onClose}
      onSubmit={(close) => { if (amount !== null) void put(amount, close) }}
      footer={(close) => (
        <>
          {limit !== undefined && <button type="button" className="button medium key-limit-off" disabled={!!saving} onClick={() => void put(null, close)}><Waits on={saving === 'remove'} failed={!!error}>Remove limit</Waits></button>}
          <button type="button" className="button medium" onClick={close}>Cancel</button>
          <button type="submit" className="button medium success" disabled={!!saving || amount === null}><Waits on={saving === 'save'} failed={!!error}>Save</Waits></button>
        </>
      )}
    >
      <label className="field">
        <span className="field-label">US dollars a month</span>
        <input className="num" aria-label="US dollars a month" inputMode="decimal" enterKeyHint="done" autoComplete="off" autoFocus placeholder="25" maxLength={12} value={typed} onFocus={(e) => e.target.select()} onChange={(e) => setTyped(e.target.value)} />
        <span className="field-description">Shown beside what your agents spend on this key. Nothing stops when it is reached.</span>
      </label>
      <FormError>{error}</FormError>
    </Dialog>
  )
}
