// More than one hub in this app: which one he is at, the way to the others, and adding one.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CountBadge } from '../CountBadge.tsx'
import { Dialog } from '../Dialog.tsx'
import { FormError } from '../ErrorNote.tsx'
import { Row, Rows } from '../first/First.tsx'
import { Icon, type IconName } from '../icons.tsx'
import { appCan, appInfo } from '../native.ts'
import { beside, Sheet, usePress, type SheetSpec } from '../Sheet.tsx'
import { initials } from '../ServerRail.tsx'
import { Waits } from '../WaitRing.tsx'
import { signOut } from '../signout.ts'
import { isDesktop } from '../viewport.ts'
import { store } from '../store.ts'
import { addHub, dropNewHub, hubFailure, hubOfLink, nameHub, onOtherCall, showHub, useHubs, useOtherHubs, type HubPlace } from './hubs.ts'
import { E } from '../emoji.tsx'
import { signsOf } from '../../../src/signs.ts'
import { inSentence } from '../direction.ts'

export const ADD_HUB = 'Add another Vocorum'

/** Above everything of this hub in the rail: every hub, in the same order on every page. */
export function HubRail() {
  const hubs = useHubs()
  const [menu, setMenu] = useState<SheetSpec | null>(null)
  const [asking, setAsking] = useState<'name' | 'remove' | null>(null)
  const here = hubs.find((h) => h.here)
  if (hubs.length < 2 || !here) return null
  // As a server's: beside the picture on a phone, at the pointer's height on a computer. A page speaks for its own hub only.
  const open = (h: HubPlace, el: HTMLElement, at: { x: number; y: number }) => setMenu({
    ...(isDesktop() ? { at: { x: el.getBoundingClientRect().right + 4, y: at.y }, plain: true } : { at: beside(el.querySelector('.rail-guild') ?? el, 'right'), popover: true }),
    title: h.name,
    groups: h.here
      ? [[{ label: 'Rename', icon: 'pencil', leads: true, run: () => setAsking('name') }], [{ label: 'Remove from This App', icon: 'signout', red: true, leads: true, run: () => setAsking('remove') }]]
      : [[{ label: `Go to ${h.name}`, icon: 'join', run: () => goTo(h.id) }]],
  })
  return (
    <>
      <div className="rail-hubs" role="group" aria-label="Hubs">
        {hubs.map((h) => <HubTile key={h.id} hub={h} onPress={(el, at) => open(h, el, at)} />)}
      </div>
      <i className="rail-line" aria-hidden />
      {menu && <Sheet spec={menu} onClose={() => setMenu(null)} />}
      {asking === 'name' && <NameHub was={here.name} onClose={() => setAsking(null)} />}
      {asking === 'remove' && <RemoveHub onClose={() => setAsking(null)} />}
    </>
  )
}

const goTo = (id: string) => void showHub(id).catch(() => store.fail('That hub could not be opened.'))
/** From the plus. */
export const newHub = () => void addHub().catch(() => store.fail('Another Vocorum could not be added.'))

function HubTile({ hub: h, onPress }: { hub: HubPlace; onPress: (el: HTMLElement, at: { x: number; y: number }) => void }) {
  const self = useRef<HTMLButtonElement>(null)
  const press = usePress((at) => self.current && onPress(self.current, at))
  const other = !h.here
  return (
    <button ref={self} type="button" className={`rail-item rail-hub${h.here ? ' active' : ''}${other && h.unread ? ' unread' : ''}`} aria-current={h.here}
      title={h.name} aria-label={`${h.name}${other && h.unread ? `, ${h.unread} unread` : ''}${other && h.call ? ', in a call' : ''}`} {...press} onClick={() => other && goTo(h.id)}>
      <span className="rail-hub-tile">
        {other && <i className="rail-pip"><i /></i>}
        <span className="rail-guild" dir="auto" data-long={signsOf(initials(h.name)).length > 2 || undefined}><E>{initials(h.name)}</E></span>
        {other && h.call && <span className="rail-speaker" aria-hidden><Icon name="speaker" size={14} /></span>}
        {other && <CountBadge count={h.unread} className="rail-badge" />}
      </span>
      <span className="rail-hub-name" dir="auto" aria-hidden>{h.name}</span>
    </button>
  )
}

/** Takes the hub of this page out of the app. The log out of today, for this place alone. */
function RemoveHub({ onClose }: { onClose: () => void }) {
  const here = useHubs().find((h) => h.here)
  const { busy, error, run } = useAsk('It was not removed.')
  if (!here) return null
  return (
    <Dialog title={`Remove ${inSentence(here.name)}?`} className="hub-name" onClose={onClose} footer={(close) => <>
      <button type="button" className="button" onClick={close}>Cancel</button>
      <button type="button" className="button danger" disabled={busy} onClick={() => void run(signOut, () => {})}><Waits on={busy} failed={!!error}>Remove</Waits></button>
    </>}>
      <p>Only this app forgets it. Drafts you have not sent go with it.{here.own && ' This app also gets its updates from it.'}</p>
      <FormError>{error}</FormError>
    </Dialog>
  )
}

/** A way out on a page with no rail, where no notice is drawn either: what failed is said here. A row of a card, or a button of its own. */
function Way({ icon, disabled, go, failed, children }: { icon?: IconName; disabled?: boolean; go: () => Promise<unknown>; failed: string; children: ReactNode }) {
  const { busy, error, run } = useAsk(failed)
  const press = { disabled: disabled || busy, onClick: () => void run(go, () => {}) }
  return (
    <>
      {icon ? <Row icon={icon} {...press}>{children}</Row> : <button type="button" className="button wide" {...press}>{children}</button>}
      <FormError>{error}</FormError>
    </>
  )
}

/** The ways out of a page that has no rail to show, as rows of its card: the first screen, no servers, a hub out of reach. */
export function OtherHubs({ disabled }: { disabled?: boolean }) {
  return <>{useOtherHubs().map((h) => <Way key={h.id} icon="join" disabled={disabled} go={() => showHub(h.id)} failed="That hub could not be opened.">Go to {inSentence(h.name)}</Way>)}</>
}

/** The first screen's ways out: back from adding a hub (`fresh`: nothing is added in this place yet), or on from one this device is no longer signed in to, which takes no other hub's code. */
export function LeaveFirstScreen({ fresh, busy }: { fresh: boolean; busy: boolean }) {
  const others = useOtherHubs(), here = useHubs().find((h) => h.here)
  const [removing, setRemoving] = useState(false)
  if (!appCan('two-hubs')) return null
  if (fresh) return !others.length ? null : <Way disabled={busy} go={dropNewHub} failed="The other hub could not be opened.">Cancel</Way>
  return (
    <Rows>
      <OtherHubs disabled={busy} />
      <Way icon="plus" disabled={busy} go={addHub} failed="Another Vocorum could not be added.">{ADD_HUB}</Way>
      {others.length > 0 && <Row icon="signout" red disabled={busy} onClick={() => setRemoving(true)}>Remove {inSentence(here?.name)} from this app</Row>}
      {removing && <RemoveHub onClose={() => setRemoving(false)} />}
    </Rows>
  )
}

/** Mounted once: a call is joined here while one runs at another hub. */
export function OtherCallHost() {
  const [at, setAt] = useState<{ name: string; join: () => void } | null>(null)
  useEffect(() => (onOtherCall((name, join) => setAt({ name, join })), () => onOtherCall(null)), [])
  if (!at) return null
  // The press itself joins: an iPhone plays sound only from a tap.
  return (
    <Dialog title={`Leave the call at ${inSentence(at.name)}?`} onClose={() => setAt(null)} footer={(close) => <>
      <button type="button" className="button" onClick={close}>Cancel</button>
      <button type="button" className="button success" onClick={() => { at.join(); close() }}>Leave and join</button>
    </>}>
      <p>You can be in one call at a time.</p>
    </Dialog>
  )
}

const NAME_MAX = 32

export function NameHub({ was, onSaved, onClose }: { was: string; onSaved?: () => void; onClose: () => void }) {
  const [name, setName] = useState(was)
  const { busy, error, run } = useAsk('The name was not saved.')
  const ready = Boolean(name.trim()) && !busy
  return (
    <Dialog title="Name this Vocorum" className="hub-name" onClose={onClose} onSubmit={(close) => ready && void run(() => nameHub(name.trim()), () => { onSaved?.(); close() })}
      footer={(close) => <>
        <button type="button" className="button" onClick={close}>Cancel</button>
        <button type="submit" className="button success" disabled={!ready}><Waits on={busy} failed={!!error}>Save</Waits></button>
      </>}>
      <HubName value={name} onChange={setName} />
      <FormError>{error}</FormError>
    </Dialog>
  )
}

const part = (link: string, key: string) => { try { return new URL(link).searchParams.get(key) || null } catch { return null } }

/** A pairing link while the app has a hub: whose it is, and nothing is added without his yes. `add`: what his yes does. `mine`: the link is of this page's own hub. */
export function HubLink({ link, beside: here, add, mine, onClose }: { link: string; beside: string; add: (name: string) => Promise<void>; mine?: () => void; onClose: () => void }) {
  const there = (part(link, 'h') ?? 'hub').toLowerCase(), called = there.endsWith('.ts.net') ? there.split('.')[0]! : there
  const [known, setKnown] = useState<Awaited<ReturnType<typeof hubOfLink>> | undefined>()
  const [name, setName] = useState(called.slice(0, NAME_MAX))
  const { busy, error, run } = useAsk('The hub was not added.')
  const own = useHubs().find((h) => h.here)?.id
  useEffect(() => {
    let gone = false
    void hubOfLink(link).then((k) => {
      if (gone) return
      if (k && !k.changed && k.id === own && mine) mine()
      else setKnown(k)
      // Not known whether he has it: he is asked all the same, and the app refuses one it has.
    }, () => { if (!gone) setKnown(null) })
    return () => { gone = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link])
  if (known === undefined) return null
  if (known && !known.changed) return (
    <Dialog title="Already added" className="pair-link-notice" onClose={onClose} footer={(close) => <>
      <button type="button" className="button" onClick={close}>Close</button>
      <button type="button" className="button primary" onClick={() => { close(); goTo(known.id) }}>Go to {inSentence(known.name)}</button>
    </>}>
      <p>{inSentence(known.name)} is in this app already.</p>
    </Dialog>
  )
  const ready = Boolean(name.trim()) && !busy
  return (
    <Dialog title={`Add ${inSentence(called)} beside ${inSentence(here)}?`} className="hub-name" onClose={onClose} onSubmit={(close) => ready && void run(() => add(name.trim()), close)}
      footer={(close) => <>
        <button type="button" className="button" onClick={close}>Cancel</button>
        <button type="submit" className="button success" disabled={!ready}><Waits on={busy} failed={!!error}>Add</Waits></button>
      </>}>
      <p className="hub-address">{[there, part(link, 'a')].filter(Boolean).join(', ')}</p>
      {known && <>
        <p>{inSentence(known.name)} has this address too, but another certificate.</p>
        <p>If it was set up again, add this device again there.</p>
        <Rows><Row icon="join" onClick={() => { onClose(); goTo(known.id) }}>Go to {inSentence(known.name)}</Row></Rows>
      </>}
      <HubName value={name} onChange={setName} />
      <FormError>{error}</FormError>
    </Dialog>
  )
}

function HubName({ value, onChange }: { value: string; onChange: (name: string) => void }) {
  return (
    <label className="field">
      <span className="field-label">Name in this app</span>
      <input dir="auto" value={value} maxLength={NAME_MAX} autoFocus autoComplete="off" onChange={(e) => onChange(e.target.value)} />
    </label>
  )
}

function useAsk(failed: string) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (ask: () => Promise<unknown>, done: () => void) => {
    setBusy(true)
    setError(null)
    try {
      await ask()
      done()
    } catch (e) {
      setError(hubFailure(e, failed))
    }
    setBusy(false)
  }
  return { busy, error, run }
}

/** Added by a code or a picture of one, or his only hub until now, it has only the name its computer gives itself: asked for once, when he sees this page. */
export function NameNewHub() {
  const [was, setWas] = useState<string | null>(null)
  const saved = useRef(false), asked = useRef(false)
  const hubs = useHubs(), seen = hubs.length > 1 && hubs.some((h) => h.here && h.front)
  useEffect(() => {
    if (!seen || asked.current) return
    void appInfo().then((i) => {
      if (asked.current || !i.place || i.place.named) return
      asked.current = true
      setWas(i.place.name)
    }).catch(() => {})
  }, [seen])
  return was === null ? null : <NameHub was={was} onSaved={() => { saved.current = true }} onClose={() => { setWas(null); if (!saved.current) void nameHub(was).catch(() => {}) }} />
}
