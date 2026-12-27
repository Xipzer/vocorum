// What an End did (POST /client/people/:id/end): who is out, what was not done, what only he can do, and Undo for as long
// as the hub takes it back.

import { useEffect, useRef, useState } from 'react'
import { api, ApiError, type EndedAccess } from '../api.ts'
import { Dialog } from '../Dialog.tsx'
import { NewCode } from '../SettingsPeople.tsx'
import { FormError } from '../ErrorNote.tsx'
import { longDay } from '../time-format.ts'
import { Waits } from '../WaitRing.tsx'
import { openOutside } from '../outside.ts'
import { inSentence } from '../direction.ts'

export const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
const TAILSCALE = 'https://login.tailscale.com/admin/machines'

/** `undoBy`: on this page's own clock (performance.now), counted from when the hub's answer arrived. */
export type EndedShown = { who: { id: string; name: string }; ended: EndedAccess | null; undoBy: number }

/** Undo until `undoBy`. Gone (410) it is over; any other failure offers it again for what is left of its time. */
export function useUndoTime(undoBy: number, ask: () => Promise<unknown>) {
  const [undo, setUndo] = useState<'may' | 'asks' | 'done' | null>(undoBy > performance.now() ? 'may' : null)
  const [notBack, setNotBack] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  // Tried again: that answer has its own time.
  useEffect(() => { if (undoBy > performance.now()) setUndo('may') }, [undoBy])
  useEffect(() => {
    if (undo !== 'may') return
    const timer = window.setTimeout(() => setUndo(null), Math.max(0, undoBy - performance.now()))
    return () => window.clearTimeout(timer)
  }, [undo, undoBy])
  const back = async () => {
    setUndo('asks')
    setNotBack(false)
    const how = await ask().then(() => 'done' as const, (e) => e instanceof ApiError && e.status === 410 ? null : 'may' as const)
    if (!alive.current) return
    setUndo(how)
    setNotBack(how !== 'done')
  }
  return { undo, notBack, back, alive }
}

/** `guest`: somebody who only read what was shared. */
export function Ended({ who, ended, undoBy, guest = false, busy, onAgain, onClose }: EndedShown & { guest?: boolean;  busy: boolean; onAgain: () => void; onClose: () => void }) {
  const { undo, notBack, back, alive } = useUndoTime(undoBy, () => api.undoEndAccess(who.id))
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set())
  const [failed, setFailed] = useState<string | null>(null)
  const step = (name: EndedAccess['steps'][number]['step']) => ended?.steps.find((s) => s.step === name)
  // Out is said only once he is signed out and in no server: until then he can still give orders.
  const out = Boolean(step('sign-out')?.ok && step('servers')?.ok)
  const left = ended?.steps.filter((s) => !s.ok).map((s) => (guest && s.step === 'servers' ? 'closing what was shared' : LEFT[s.step]) + (s.failed?.length ? ` (${s.failed.join(', ')})` : '')) ?? []
  const remove = async (a: EndedAccess['added'][number]) => {
    setFailed(null)
    const ok = await api.removeAdded(who.id, a).then(() => true, () => false)
    if (!alive.current) return
    if (ok) setGone((g) => new Set(g).add(a.kind + a.id))
    else setFailed(`${a.name} was not removed. Try again.`)
  }
  if (undo === 'done' && guest) return (
    <Dialog title={`${inSentence(who.name)} is back`} className="access-sheet" onClose={onClose} footer={(close) => <button type="button" className="button primary" onClick={close}>Done</button>}>
      <p>Everything is shared again as it was. Their devices need a new code.</p>
    </Dialog>
  )
  if (undo === 'done') return (
    <Dialog title={`${inSentence(who.name)} is back in your servers`} className="access-sheet" onClose={onClose} footer={(close) => <button type="button" className="button primary" onClick={close}>Done</button>}>
      <p>What was stopped does not go on, and their devices stay signed out.</p>
      <NewCode who={who} />
    </Dialog>
  )
  const added = ended?.added.filter((a) => !gone.has(a.kind + a.id)) ?? []
  return (
    <Dialog title={out ? `${inSentence(who.name)} is out` : `${inSentence(who.name)} may still have access`} className="access-sheet" onClose={onClose} footer={(close) => <>
      {(undo === 'may' || undo === 'asks') && <button type="button" className="button" disabled={undo === 'asks'} onClick={() => void back()}>Undo</button>}
      <button type="button" className={`button${ended && !left.length ? ' primary' : ''}`} onClick={close}>{ended && !left.length ? 'Done' : 'Close'}</button>
      {(!ended || left.length > 0) && <button type="button" className="button success" disabled={busy} onClick={onAgain}><Waits on={busy} failed={null}>Try again</Waits></button>}
    </>}>
      {!ended ? <p role="status">The hub did not say that it ended.</p> : <>
        {ended.already ? <p>{inSentence(who.name)} was out already.</p>
          : out && <p>{guest ? `Signed out on ${count(step('sign-out')!.count ?? 0, 'device')}. ${count(step('servers')!.count ?? 0, 'share')} closed.` : `Signed out on ${count(step('sign-out')!.count ?? 0, 'device')}, taken out of ${count(step('servers')!.count ?? 0, 'server')}.`}</p>}
        {left.length > 0 && <p role="status">{`Not done: ${left.join(', ')}.`}</p>}
        {notBack && <FormError>{undo ? 'That was not undone. Try again.' : guest ? 'That could not be undone. Share with… makes a new guest.' : `That could not be undone. Invite ${inSentence(who.name)} again in Settings, Members.`}</FormError>}
        {out && guest && ended.tailscale && <ul className="access-list">
          <li><span>Stop sharing in Tailscale too</span><button type="button" className="button" onClick={() => void openOutside(TAILSCALE)}>Open Tailscale</button></li>
        </ul>}
        {out && !guest && <>
          <h3>{ended.from_discord ? 'Two things only you can do' : 'One thing only you can do'}</h3>
          <ul className="access-list">
            <li><span>Stop sharing this computer in Tailscale</span><button type="button" className="button" onClick={() => void openOutside(TAILSCALE)}>Open Tailscale</button></li>
            {ended.from_discord && <li><span>Take the role away on Discord too</span></li>}
          </ul>
          <h3>{`Added while ${inSentence(who.name)} had access`}</h3>
          {added.length > 0 && <ul className="access-list">
            {added.map((a) => <li key={a.kind + a.id}><span><bdi>{a.name}</bdi><small>{KINDS[a.kind]}</small></span><button type="button" className="button" onClick={() => void remove(a)}>Remove</button></li>)}
          </ul>}
          <FormError>{failed}</FormError>
          <p>{[
            added.length === 0 && 'Nothing that the hub knows of.',
            ended.since !== null && `Since ${longDay(ended.since)}. Earlier is not known.`,
            ended.missing.includes('routine') && 'Routines could not be checked.',
          ].filter(Boolean).join(' ')} Not listed: programs or keys put on this computer. Ask your agent to look.</p>
        </>}
      </>}
    </Dialog>
  )
}
const LEFT = { 'sign-out': 'signing out', servers: 'taking out of the servers', account: 'forgetting the Tailscale account', runs: 'stopping what still runs' } as const
const KINDS = { device: 'Device signed in as you', code: 'Open sign-in code for you', person: 'Person', role: 'Role', bot: 'Bot', routine: 'Routine' } as const
