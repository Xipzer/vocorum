// Who else may give orders to this hub's agents, and so has full access to its computer: one line above his own
// name, for the hub's owner alone, and one press that ends it (helper-access-contract.md). The hub works out who it
// is; here it is only shown. It cannot be closed: it goes when nobody has such access any more.

import { useEffect, useState } from 'react'
import { api, type FullAccess } from '../api.ts'
import { Dialog } from '../Dialog.tsx'
import { Icon } from '../icons.tsx'
import { useStore } from '../store.ts'
import { Waits } from '../WaitRing.tsx'
import { count, Ended, type EndedShown } from './Ended.tsx'

const NOBODY: FullAccess[] = []

type Shown = { of: 'list' } | ({ of: 'ended' } & EndedShown)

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
  const end = async (who: EndedShown['who']) => {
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
          <span>{one ? <><b dir="auto">{one.name}</b> {one.devices ? 'has full access to this computer' : 'will have full access once signed in'}</> : <><b>{people.length} people</b> have full access</>}</span>
        </button>
        {one ? <button type="button" className="button" disabled={!!busy} onClick={() => void end(one)}><Waits on={!!busy} failed={null}>End access</Waits></button>
          : <button type="button" className="button" onClick={() => setShown({ of: 'list' })}>Show</button>}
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
            <span><b dir="auto">{p.name}</b><small>{p.devices ? `Signed in on ${count(p.devices, 'device')}` : 'Not signed in yet'}</small></span>
            <button type="button" className="button" disabled={!!busy} onClick={() => onEnd(p)}><Waits on={busy === p.id} failed={null}>End access</Waits></button>
          </li>
        ))}
      </ul>
      <p>Whoever gives orders to your agents can do anything on this computer, and change Vocorum itself, this line included. What was read cannot be taken back.</p>
    </Dialog>
  )
}
