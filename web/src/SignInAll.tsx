// "Sign in on all computers": where each stands, the approval that is wanted now, and the field for the address where the app
// cannot catch it (sign-in-all.ts).

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Component } from './api.ts'
import { isOffer, SIGN_IN_ALL } from '../../src/offer.ts'
import { listed } from './account-actions.ts'
import { awayNow, awayState, useComputer } from './computer-away.ts'
import { usePlans } from './dashboard-reports.ts'
import { Dialog } from './Dialog.tsx'
import { inSentence } from './direction.ts'
import { FormError } from './ErrorNote.tsx'
import { useGuest } from './guests/frames.ts'
import { MachineFace } from './MachineFace.tsx'
import { iosApp } from './native.ts'
import { PasteField } from './PasteField.tsx'
import { named, signedOutOn, type PlanAccount } from './plans.ts'
import { looksWhole, SIGN_IN_FEATURE, SignInRun, type Row } from './sign-in-all.ts'
import { StopButton } from './StopButton.tsx'
import { machineName, store, useMachineName, useStore } from './store.ts'
import { useMediaQuery } from './viewport.ts'
import { WaitLine } from './WaitRing.tsx'

const MAKERS = ['Claude', 'ChatGPT']
/** Where a login is not signed in, what the menu says for that, and what a press does. Undefined with one computer, where
 *  there is nothing to go on to, and with an older Kimaki: that signs in with /login in its chat (login.tsx). */
export function signInWhere(a: PlanAccount, name: string) {
  const d = store.data
  if (a.kind !== 'plan' || !MAKERS.includes(a.provider) || d.state?.hub_owner !== true || !d.state.features?.includes(SIGN_IN_FEATURE) || d.machines.length < 2) return undefined
  const can = (m: { features?: string[] }) => m.features?.includes(SIGN_IN_FEATURE) === true
  const out = signedOutOn(a), signedIn = (m: string) => a.status !== 'login' && a.machines.includes(m) && !out.includes(m)
  const machines = d.machines.filter((m) => signedIn(m.name) || can(m) || m.online === false).map((m) => m.name)
  const missing = machines.filter((m) => !signedIn(m)), there = missing.filter((m) => !awayNow(m))
  if (!missing.length || !d.machines.some(can)) return undefined
  const one = missing.length === 1 ? missing[0]! : undefined
  return {
    missing, there,
    label: one ? `Sign In on ${inSentence(machineName(one))}` : 'Sign In on All Computers',
    sub: one ? awayNow(one) : `Not signed in on ${listed(missing)}`,
    run: () => host.open?.({ id: a.id, name, machines, signedIn: machines.filter(signedIn) }),
  }
}

type Open = { id: string; name: string; machines: string[]; signedIn: string[] }
const host: { open?: (spec: Open) => void } = {}

/** The one window, whichever place opened it: a login's menu, the Usage page, an agent's message. */
export function SignInHost() {
  const [spec, setSpec] = useState<{ at: Open } | null>(null)
  useEffect(() => { host.open = (at) => setSpec({ at }); return () => { host.open = undefined } }, [])
  return spec && <SignInAll key={spec.at.id} spec={spec.at} onClose={() => setSpec((now) => (now === spec ? null : now))} />
}

/** The button of a row that has nothing else. */
export const restOf = (row: Component): Component | undefined => { const all: Component[] = row['components'] ?? []; return all.length === 1 && isOffer(all[0]!) ? all[0] : undefined }
/** An agent's button after a sign-in in its chat (src/offer.ts): there while a computer can still be signed in. */
export function SignInRest({ c }: { c: Component }) {
  const id = String(c['custom_id']).slice(SIGN_IN_ALL.length), guest = useGuest()
  const accounts = usePlans() ?? [], own = id.slice(id.indexOf(':') + 1).toLowerCase()
  const account = accounts.find((a) => a.id === id) ?? accounts.find((a) => a.kind === 'plan' && a.account?.toLowerCase() === own && a.id.split(':')[0] === id.split(':')[0])
  const where = useStore(() => (account && signInWhere(account, named(account, accounts))?.there.join('\n')) || '')
  return where && !guest ? <div className="action-row"><button type="button" className="button success" onClick={() => signInWhere(account!, named(account!, accounts))?.run()}>{c['label']}</button></div> : null
}

function SignInAll({ spec, onClose }: { spec: Open; onClose: () => void }) {
  const { machines, signedIn, name } = spec
  const [run] = useState(() => new SignInRun(spec.id, machines, signedIn)), nameOf = useMachineName(), accounts = usePlans() ?? []
  const whose = (id: string) => { const a = accounts.find((b) => b.id === id); return a && named(a, accounts) }
  const { rows, at, page, opened, catching, error } = useSyncExternalStore(run.subscribe, () => run.state)
  const [typed, setTyped] = useState(''), coarse = useMediaQuery('(pointer: coarse)')
  const missing = machines.filter((m) => !signedIn.includes(m)), asks = at !== null && rows.get(at)?.sign === 'asks'
  useEffect(() => { run.start(); return () => run.stop() }, [run])
  useEffect(() => setTyped(''), [at])
  // A paste has all of it at once: it needs no press of its own.
  const type = (text: string) => { const whole = text.length - typed.length > 8 && looksWhole(text); setTyped(text); if (whole && asks) void run.answer(text) }
  const follows = at === null ? run.next() : undefined
  // On an iPhone the maker's page stands over this one: the field is there when he comes back from it with nothing.
  const field = at !== null && page?.paste !== false && (!catching || iosApp())
  return (
    <Dialog
      title={missing.length === 1 ? `Sign in on ${inSentence(nameOf(missing[0]!))}` : 'Sign in on all computers'}
      sub={name}
      className="key-limit"
      onClose={onClose}
      onSubmit={() => { if (asks && looksWhole(typed)) void run.answer(typed) }}
      footer={(close) => at !== null ? <>
        <StopButton onClick={close} />
        <button type="button" className={`button${opened ? '' : ' success'}`} disabled={!page || !asks} onClick={run.open}>{opened ? 'Open again' : 'Open page'}</button>
      </> : follows ? <>
        <button type="button" className="button" onClick={close}>Done</button>
        <button type="button" className="button success" onClick={run.on}>{`Go on with ${inSentence(nameOf(follows))}`}</button>
      </> : <button type="button" className="button success" onClick={close}>Done</button>}
    >
      <div className="field usage-limit sign-all">
        {machines.map((m) => <SignRow key={m} machine={m} row={rows.get(m)!} name={nameOf(m)} page={page !== null} other={whose} again={at === null ? () => run.again(m) : undefined} />)}
      </div>
      {field && <label className="field sign-all-address">
        <span className="field-label">Address of the last page</span>
        <PasteField value={typed} disabled={!asks || !page} onChange={(e) => type(e.target.value)} placeholder="http://localhost…" autoComplete="off" autoCapitalize="none" enterKeyHint="done" autoFocus={!coarse} />
        <span className="field-description">After you approve, a page does not load. Paste its address here.</span>
      </label>}
      <FormError>{error}</FormError>
    </Dialog>
  )
}

function SignRow({ machine, row, name, page, other, again }: { machine: string; row: Row; name: string; /** The maker's page is here to be opened. */ page: boolean; other: (id: string) => string | undefined; again?: () => void }) {
  const it = useComputer(machine), off = row.sign === 'next' && it?.online === false
  const bad = row.sign === 'failed' || row.sign === 'other'
  const why = row.sign === 'other' ? `Signed in as ${inSentence((row.account && other(row.account)) ?? 'another account')}` : row.why ?? 'Not signed in'
  return (
    <div className="usage-limit-row" data-sign={off ? 'off' : row.sign}>
      <MachineFace machine={machine} named />
      <span><bdi>{name}</bdi>{(bad || row.why) && <small className="sign-why">{why}</small>}</span>
      {bad ? <button type="button" className="button small" disabled={!again} aria-label={`Try again on ${name}`} onClick={again}>Try again</button>
        : <span className="sign-says" role="status">{off ? awayState(it) : row.sign === 'next' ? 'Next' : <WaitLine done={row.sign === 'done'}>{row.sign === 'done' ? 'Signed in' : row.sign === 'checks' ? 'Signing in' : page ? 'Approve in the browser' : 'Getting the page'}</WaitLine>}</span>}
    </div>
  )
}
