// Who else may give orders to this hub's agents, and so has full access to its computer: one line above his own
// name, for the hub's owner alone, and one press that ends it (helper-access-contract.md). The hub works out who it
// is; here it is only shown. It cannot be closed: it goes when nobody has such access any more.

import { useEffect, useRef, useState } from 'react'
import { api, ApiError, type EndedAccess, type FullAccess } from '../api.ts'
import { Dialog } from '../Dialog.tsx'
import { FormError } from '../ErrorNote.tsx'
import { Icon } from '../icons.tsx'
import { useStore } from '../store.ts'
import { Waits } from '../WaitRing.tsx'

const NOBODY: FullAccess[] = []
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
const TAILSCALE = 'https://login.tailscale.com/admin/machines'

type Shown = { of: 'list' } | { of: 'ended'; who: FullAccess; ended: EndedAccess | null; undoBy: number; back?: boolean }

export function FullAccessLine() {
  const on = useStore((d) => d.state?.hub_owner === true && d.state.features?.includes('full-access-v1') === true)
  const people = useStore((d) => d.state?.full_access) ?? NOBODY
  const [shown, setShown] = useState<Shown | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const there = on && people.length > 0
  useEffect(() => {
    document.documentElement.dataset['access'] = there ? 'on' : 'off'
    return () => { delete document.documentElement.dataset['access'] }
  }, [there])
  const end = async (who: FullAccess) => {
    if (busy) return
    setBusy(who.id)
    const ended = await api.endAccess(who.id).catch(() => null)
    setBusy(null)
    setShown({ of: 'ended', who, ended, undoBy: performance.now() + (ended?.undo_ms ?? 0) })
  }
  const one = people.length === 1 ? people[0]! : null
  return <>
    {/* The mark is there from the start, so a reader says the line when it appears. */}
    <div role="status" className={there ? 'access-line' : undefined}>
      {there && <>
        <button type="button" className="access-line-who" title="Full access" onClick={() => setShown({ of: 'list' })}>
          <Icon name="monitor" size={20} />
          <span>{one ? <><b>{one.name}</b> {one.devices ? 'has full access to this computer' : 'will have full access once signed in'}</> : <><b>{people.length} people</b> have full access</>}</span>
        </button>
        {one ? <button type="button" className="button small" disabled={!!busy} onClick={() => void end(one)}><Waits on={!!busy} failed={null}>End access</Waits></button>
          : <button type="button" className="button small" onClick={() => setShown({ of: 'list' })}>Show</button>}
      </>}
    </div>
    {shown?.of === 'list' && <People people={people} busy={busy} onEnd={(who) => void end(who)} onClose={() => setShown(null)} />}
    {shown?.of === 'ended' && <Ended key={shown.who.id} {...shown} busy={!!busy} onAgain={() => void end(shown.who)} onClose={() => setShown(null)} />}
  </>
}

function People({ people, busy, onEnd, onClose }: { people: FullAccess[]; busy: string | null; onEnd: (who: FullAccess) => void; onClose: () => void }) {
  // Ended from another device of his: nothing is left to show.
  const none = people.length === 0
  useEffect(() => { if (none) onClose() }, [none])
  return (
    <Dialog title="Full access" className="access-sheet" onClose={onClose}>
      <ul className="access-list">
        {people.map((p) => (
          <li key={p.id}>
            <span><b>{p.name}</b><small>{p.devices ? `Signed in on ${count(p.devices, 'device')}` : 'Not signed in yet'}</small></span>
            <button type="button" className="button small" disabled={!!busy} onClick={() => onEnd(p)}><Waits on={busy === p.id} failed={null}>End access</Waits></button>
          </li>
        ))}
      </ul>
      <p>Whoever gives orders to your agents can do anything on this computer, and change Vocorum itself, this line included. What was read cannot be taken back.</p>
    </Dialog>
  )
}

function Ended({ who, ended, undoBy, busy, onAgain, onClose }: Extract<Shown, { of: 'ended' }> & { busy: boolean; onAgain: () => void; onClose: () => void }) {
  const [undo, setUndo] = useState<'may' | 'asks' | 'done' | null>(undoBy > performance.now() ? 'may' : null)
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set())
  const [notBack, setNotBack] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  // Tried again: that answer has its own time.
  useEffect(() => { if (undoBy > performance.now()) setUndo('may') }, [undoBy])
  useEffect(() => {
    if (undo !== 'may') return
    const timer = window.setTimeout(() => setUndo(null), Math.max(0, undoBy - performance.now()))
    return () => window.clearTimeout(timer)
  }, [undo, undoBy])
  const step = (name: EndedAccess['steps'][number]['step']) => ended?.steps.find((s) => s.step === name)
  // Out is said only once he is signed out and in no server: until then he can still give orders.
  const out = Boolean(step('sign-out')?.ok && step('servers')?.ok)
  const left = ended?.steps.filter((s) => !s.ok).map((s) => LEFT[s.step] + (s.failed?.length ? ` (${s.failed.join(', ')})` : '')) ?? []
  const back = async () => {
    setUndo('asks')
    setNotBack(false)
    const how = await api.undoEndAccess(who.id).then(() => 'done' as const, (e) => e instanceof ApiError && e.status === 410 ? null : 'may' as const)
    if (!alive.current) return
    // Offered again for what is left of its time, as the hub takes it.
    setUndo(how)
    setNotBack(how !== 'done')
  }
  const remove = async (a: EndedAccess['added'][number]) => {
    setFailed(null)
    const ok = await api.removeAdded(who.id, a).then(() => true, () => false)
    if (!alive.current) return
    if (ok) setGone((g) => new Set(g).add(a.kind + a.id))
    else setFailed(`${a.name} was not removed. Try again.`)
  }
  if (undo === 'done') return (
    <Dialog title={`${who.name} is back in your servers`} className="access-sheet" onClose={onClose} footer={(close) => <button type="button" className="button primary" onClick={close}>Done</button>}>
      <p>Their devices need a new link: Settings, Members, Invite. What was stopped does not go on.</p>
    </Dialog>
  )
  const added = ended?.added.filter((a) => !gone.has(a.kind + a.id)) ?? []
  return (
    <Dialog title={out ? `${who.name} is out` : `${who.name} may still have access`} className="access-sheet" onClose={onClose} footer={(close) => <>
      {(undo === 'may' || undo === 'asks') && <button type="button" className="button" disabled={undo === 'asks'} onClick={() => void back()}>Undo</button>}
      <button type="button" className={`button${ended && !left.length ? ' primary' : ''}`} onClick={close}>{ended && !left.length ? 'Done' : 'Close'}</button>
      {(!ended || left.length > 0) && <button type="button" className="button primary" disabled={busy} onClick={onAgain}><Waits on={busy} failed={null}>Try again</Waits></button>}
    </>}>
      {!ended ? <FormError>The hub did not say that it ended.</FormError> : <>
        {ended.already ? <p>{who.name} was out already.</p>
          : out && <p>{`Signed out on ${count(step('sign-out')!.count ?? 0, 'device')}, taken out of ${count(step('servers')!.count ?? 0, 'server')}.`}</p>}
        {left.length > 0 && <FormError>{`Not done: ${left.join(', ')}.`}</FormError>}
        {notBack && <FormError>{undo ? 'That was not undone. Try again.' : `That could not be undone. Invite ${who.name} again in Settings, Members.`}</FormError>}
        {out && <>
          <h3>{ended.from_discord ? 'Two things only you can do' : 'One thing only you can do'}</h3>
          <ul className="access-list">
            <li><span>Stop sharing this computer in Tailscale</span><button type="button" className="button small" onClick={() => void window.open(TAILSCALE, '_blank', 'noopener')}>Open Tailscale</button></li>
            {ended.from_discord && <li><span>Take the role away on Discord too</span></li>}
          </ul>
          <h3>{`Added while ${who.name} had access`}</h3>
          {added.length > 0 && <ul className="access-list">
            {added.map((a) => <li key={a.kind + a.id}><span>{a.name}<small>{KINDS[a.kind]}</small></span><button type="button" className="button small" onClick={() => void remove(a)}>Remove</button></li>)}
          </ul>}
          <FormError>{failed}</FormError>
          <p>{[
            added.length === 0 && 'Nothing that the hub knows of.',
            ended.since !== null && `Since ${new Date(ended.since).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}. Earlier is not known.`,
            ended.missing.includes('routine') && 'Routines could not be checked.',
          ].filter(Boolean).join(' ')} Programs or keys put on this computer are not in this list. Ask your agent to look.</p>
        </>}
      </>}
    </Dialog>
  )
}
const LEFT = { 'sign-out': 'signing out', servers: 'taking out of the servers', account: 'forgetting the Tailscale account', runs: 'stopping what still runs' } as const
const KINDS = { device: 'Device signed in as you', code: 'Open sign-in code for you', person: 'Person', role: 'Role', bot: 'Bot', routine: 'Routine' } as const
