// His own limits (docs/plan-usage.md). A key's: one amount a month, only shown beside what was spent. A login's: a share
// of its week, on every computer or one, past which agents go on with another login.

import { useRef, useState, type ReactNode } from 'react'
import { call } from './api.ts'
import { LIES, useTyped } from './kept.ts'
import { Dialog } from './Dialog.tsx'
import { FormError } from './ErrorNote.tsx'
import { failureText } from './failure.ts'
import { MachineFace } from './MachineFace.tsx'
import { ownLimit, share, week, whole, type PlanAccount } from './plans.ts'
import { store, useMachineName } from './store.ts'
import { UsageBar } from './UsageBar.tsx'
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

/** What both have: one thing saved at a time, or taken off, and shut once the hub has it. */
function LimitDialog({ account, title, name, set, amount, children, onClose }: { account: PlanAccount; title: string; name: string; /** What is set now; undefined: none. */ set: object | undefined; /** What is typed; null: not to be saved. */ amount: object | null; children: ReactNode; onClose: (away: boolean) => void }) {
  const [saving, setSaving] = useState<'save' | 'remove' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const out = useRef(false)
  const off = Object.fromEntries(Object.keys(amount ?? set ?? {}).map((k) => [k, null]))

  const put = async (json: object, close: () => void) => {
    if (out.current) return
    if (JSON.stringify(json) === JSON.stringify(set ?? off)) return close()
    out.current = true
    setSaving(json === off ? 'remove' : 'save')
    setError(null)
    try {
      const send = (to: object) => call(`/client/usage/plans/${encodeURIComponent(account.id)}/limit`, { method: 'PUT', json: to })
      await send(json)
      if (json === off && set) store.offerBack('Limit removed', () => send(set), 'The limit is not back.')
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
      title={title}
      sub={name}
      className="key-limit"
      onClose={onClose}
      onSubmit={(close) => { if (amount) void put(amount, close) }}
      footer={(close) => (
        <>
          {set && <button type="button" className="button key-limit-off" disabled={!!saving} onClick={() => void put(off, close)}><Waits on={saving === 'remove'} failed={!!error}>Remove limit</Waits></button>}
          <button type="button" className="button" onClick={close}>Cancel</button>
          <button type="submit" className="button success" disabled={!!saving || !amount}><Waits on={saving === 'save'} failed={!!error}>Save</Waits></button>
        </>
      )}
    >
      {children}
      <FormError>{error}</FormError>
    </Dialog>
  )
}

export function KeyLimit({ account, name, limit, onClose }: { account: PlanAccount; name: string; limit?: number; onClose: () => void }) {
  const [typed, setTyped, done] = useTyped(`key-limit:${account.id}`, limit === undefined ? '' : String(limit), LIES)
  const month = dollars(typed)
  return (
    <LimitDialog account={account} title="Monthly limit" name={name} set={limit === undefined ? undefined : { month: limit }} amount={month === null ? null : { month }} onClose={(away) => { if (!away) done(); onClose() }}>
      <label className="field">
        <span className="field-label">US dollars a month</span>
        <input className="num" aria-label="US dollars a month" inputMode="decimal" enterKeyHint="done" autoComplete="off" autoFocus placeholder="25" maxLength={12} value={typed} onFocus={(e) => e.target.select()} onChange={(e) => setTyped(e.target.value)} />
        <span className="field-description">Shown beside what your agents spend on this key. Nothing stops when it is reached.</span>
      </label>
    </LimitDialog>
  )
}

/** A whole per cent as a person types it: "70", "70%". Null when it is none; undefined when nothing is typed. */
const percent = (typed: string) => {
  const text = typed.replace(/[\s%]/g, '')
  if (!text) return undefined
  return /^\d{1,3}$/.test(text) && Number(text) >= 1 && Number(text) <= 100 ? Number(text) : null
}

/** How much of a login's week agents may use before they go on with another: on every computer, and on one of its own. */
export function UsageLimit({ account, name, onClose }: { account: PlanAccount; name: string; onClose: () => void }) {
  const nameOf = useMachineName(), machines = account.own_limit_on ?? [], several = machines.length > 1
  const [all, setAll, doneAll] = useTyped(`usage-limit:${account.id}`, String((several ? account.own_limit?.all : ownLimit(account, machines[0])) ?? ''), LIES)
  const [own, setOwn, doneOwn] = useTyped<Record<string, string>>(`usage-limit-on:${account.id}`, Object.fromEntries(machines.map((m) => [m, String(account.own_limit?.on?.[m] ?? '')])), LIES)
  const each = several ? machines.map((m) => [m, percent(own[m]!)] as const) : machines.map((m) => [m, undefined] as const)
  const every = percent(all), some = every !== undefined || each.some(([, v]) => v !== undefined)
  const amount = every === null || each.some(([, v]) => v === null) || !some ? null : { week: { ...(every !== undefined && { all: every }), on: Object.fromEntries(each.map(([m, v]) => [m, v ?? null])) } }
  const now = week(account), used = now ? share(now) : null
  const field = (label: string, value: string, set: (typed: string) => void, placeholder: string, first?: boolean) => (
    <span className="usage-limit-field"><input className="num" aria-label={`${label}, per cent of the week`} inputMode="numeric" enterKeyHint="done" autoComplete="off" autoFocus={first} placeholder={placeholder} maxLength={4} value={value} onFocus={(e) => e.target.select()} onChange={(e) => set(e.target.value)} /><span aria-hidden="true">%</span></span>
  )
  return (
    <LimitDialog account={account} title="Usage limit" name={name} set={account.own_limit && { week: account.own_limit }} amount={amount} onClose={(away) => { if (!away) (doneAll(), doneOwn()); onClose() }}>
      <div className="field usage-limit">
        <div className="usage-limit-now">
          <span>Used this week</span><b className="num">{used === null ? '' : now!.last_read === undefined ? `${whole(used)}%` : 'Reset'}</b>
          <UsageBar value={used} measure="week" marks={[...new Set(each.length > 1 ? each.flatMap(([, v]) => v ?? every ?? []) : every ? [every] : [])]} label="Used this week" />
        </div>
        <label className="usage-limit-row"><span>{several ? 'All computers' : 'Use up to'}</span>{field(several ? 'All computers' : 'Use up to', all, setAll, several ? 'None' : '70', true)}</label>
        {several && machines.map((m) => (
          <label key={m} className="usage-limit-row"><MachineFace machine={m} named /><span>{nameOf(m)}</span>{field(nameOf(m), own[m]!, (typed) => setOwn((was) => ({ ...was, [m]: typed })), every ? String(every) : 'None')}</label>
        ))}
        <span className="field-description">Past it, agents go on with another login until the week starts again.</span>
      </div>
    </LimitDialog>
  )
}
