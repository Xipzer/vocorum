// Somebody's own page (R170): all that is shared with one person, over every server, in one list. Each line can be
// stopped by itself, with Undo in its place; what is new since then waits here for his yes, and asks nowhere else; and
// End access closes all of it at once. The hub counts and decides, the page shows.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ApiError, type EndedAccess, type SignInCode } from '../api.ts'
import { Avatar } from '../Avatar.tsx'
import { Dialog } from '../Dialog.tsx'
import { FormError } from '../ErrorNote.tsx'
import { NotLoaded } from '../NotLoaded.tsx'
import { count, Ended, useUndoTime } from '../friends/Ended.tsx'
import { onBack, onCut } from '../hub-away.ts'
import { Icon } from '../icons.tsx'
import { focusHome } from '../live-rows.ts'
import { PageWaits } from '../LoadingRows.tsx'
import { sessionActions } from '../session-actions.ts'
import { Confirm } from '../Confirm.tsx'
import { nameOfUser, store, useStore } from '../store.ts'
import { dayMonth, headTime, nearDay } from '../text.ts'
import { StopButton } from '../StopButton.tsx'
import { Waits } from '../WaitRing.tsx'
import { mayShare, readsHere } from './guests.ts'
import { looksAway } from '../native.ts'
import { useVoice } from '../voice.ts'
import { GuestCode } from './GuestCode.tsx'
import { viewAs } from './view.ts'
import { personApi, type Later, type PersonShare, type PersonShares, type Undoing } from './person.ts'
import { inSentence, sideBySide } from '../direction.ts'
import { hubNow } from '../hub-clock.ts'

/** Mounted once. `sessionActions.person(id)` opens it, from wherever a name stands. */
export function PersonHost() {
  const [id, setId] = useState<string | null>(null)
  useEffect(() => {
    sessionActions.person = (userId) => { if (mayShare()) setId(userId) }
    return () => { sessionActions.person = undefined }
  }, [])
  return id && <Person key={id} id={id} onClose={() => setId(null)} />
}

/** What the hub says of him: null while it is asked for, false when no answer came, 'gone' when he is not here. */
function usePerson(id: string) {
  const [person, setPerson] = useState<PersonShares | null | false | 'gone'>(null)
  const asks = useRef(0)
  const read = () => {
    const mine = ++asks.current
    return personApi.shares(id).then(
      (now) => { if (mine === asks.current) setPerson(now) },
      // What stands there stays: a page he reads is not emptied by one answer that did not come.
      (e) => { if (mine === asks.current) setPerson((was) => e instanceof ApiError && e.status === 404 ? 'gone' : was || false) },
    )
  }
  useEffect(() => {
    void read()
    const off = store.onEvent((type, d) => { if (type === 'PERSON_SHARES' && d.user_id === id) void read() })
    // What was told while the line was gone, and the first answer where none came.
    const back = onBack(() => void read()), cut = onCut(() => void read())
    return () => { asks.current = -1; off(); back(); cut() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])
  return [person, () => { setPerson(null); void read() }, read] as const
}

const Head = ({ id, name, children }: { id: string; name: string; children: ReactNode }) => <span className="person-head">
  <Avatar id={id} size="panel" />
  <span><bdi>{name}</bdi><small>{children}</small></span>
</span>

function Person({ id, onClose }: { id: string; onClose: () => void }) {
  const [person, again, read] = usePerson(id)
  // Whose page it is stands there from the start, as tall as with what the hub says of him.
  const known = useStore(() => nameOfUser(id))
  const [ending, setEnding] = useState(false)
  const talking = useVoice().status !== 'idle'
  const [ended, setEnded] = useState<{ who: PersonShares; ended: EndedAccess | null; undoBy: number } | null>(null)
  const end = async (who: PersonShares) => {
    if (ending) return
    setEnding(true)
    const now = await personApi.end(who.id).catch(() => null)
    setEnding(false)
    setEnded({ who, ended: now, undoBy: performance.now() + (now?.undo_ms ?? 0) })
  }
  const [made, setMade] = useState<SignInCode | null>(null)
  const [making, setMaking] = useState<boolean | null>(false)
  // On how many devices he is signed in, while it is asked whether a new code may sign them out.
  const [stillOn, setStillOn] = useState<number | null>(null)
  const make = async (again = false) => {
    setStillOn(null)
    setMaking(true)
    try {
      setMade(await personApi.code(id, again))
      setMaking(false)
    } catch (e) {
      // He signed in after this was read.
      const on = !again && e instanceof ApiError && e.reason === 'signed-in' && (Number((e.body as { devices?: number }).devices) || 1)
      if (on) setStillOn(on)
      setMaking(on ? false : null)
    }
  }
  // It stays until he leaves it: closed, Undo would have no place.
  if (ended) return <Ended {...ended} guest={ended.who.guest} busy={ending} onAgain={() => void end(ended.who)} onClose={onClose} />
  if (!person || person === 'gone') return (
    <Dialog title={known ?? 'Shared'} heading={known && person !== 'gone' ? <Head id={id} name={known}>{'\u00a0'}</Head> : undefined} className="person-page" onClose={onClose} footer={(close) => person !== null && <button type="button" className="button" onClick={close}>Close</button>}>
      {person === null ? <PageWaits label="Loading" /> : person === false ? <NotLoaded retry={again} meanwhile={<PageWaits label="Loading" />}>Couldn’t load what is shared.</NotLoaded> : <p>This person is no longer here.</p>}
    </Dialog>
  )
  const { name, guest, devices, last_seen, code } = person
  if (made) return <GuestCode name={name} {...made} onClose={() => { setMade(null); void read() }} />
  const here = devices.length ? `signed in on ${count(devices.length, 'device')}` : code && code.expires_at < hubNow() ? 'the code has run out' : 'not signed in yet'
  return (
    <Dialog title={name} className="person-page" onClose={onClose} heading={
      <Head id={id} name={name}>{[guest ? 'Guest' : 'Member', here, last_seen !== null && `last here\u00a0${headTime(new Date(last_seen).toISOString())}`].filter(Boolean).join(' · ')}</Head>
    }>
      <div className="person-does">
        {guest && <button type="button" className="button primary" onClick={() => void looksAway().then(() => viewAs(id, readsHere(id)))}>View as {inSentence(name)}{talking && ' (ends your call)'}</button>}
        {guest && <button type="button" className="button" disabled={making === true} onClick={() => { if (!devices.length) return void make(); setMaking(false); setStillOn(devices.length) }}><Waits on={making === true} failed={null}>New code</Waits></button>}
        <StopButton disabled={ending} on={ending} onClick={() => void end(person)}>End access</StopButton>
      </div>
      {stillOn !== null && <Confirm title={`New code for ${inSentence(name)}?`} line={`It signs out the ${stillOn === 1 ? 'device' : count(stillOn, 'device')} they are signed in on.`} action="New code" icon="key" danger onConfirm={() => void make(true)} onClose={() => setStillOn(null)} />}
      {making === null && <FormError>There is no new code. Try again.</FormError>}
      {person.later.length > 0 && <New id={id} later={person.later} onDone={read} />}
      {/* Drawn for an empty list too: the last line he stopped still offers Undo in it. */}
      <Shares shares={person.shares} read={read}>
        <p>Nothing is shared with {inSentence(name)}. Share with… is in the menu of a thread or channel.</p>
      </Shares>
      {person.shares.length > 0 && <p>{inSentence(name)} can only read. What was read cannot be taken back.</p>}
    </Dialog>
  )
}

/** New channels and threads: each is shut until he says yes, and a no is remembered. */
function New({ id, later, onDone }: { id: string; later: Later[]; onDone: () => Promise<void> }) {
  const [asked, setAsked] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const answer = async (key: string, rows: Later[], yes: boolean) => {
    if (asked) return
    setAsked(key)
    setFailed(false)
    const ids = rows.map((l) => l.id)
    const done = await personApi.later(id, { yes: yes ? ids : [], no: yes ? [] : ids }).then(() => true, () => false)
    if (done) await onDone()
    setFailed(!done)
    setAsked(null)
  }
  const press = (key: string, rows: Later[], yes: boolean, words: string, of?: string) => (
    <button type="button" className="button" aria-label={of && `${words}: ${of}`} disabled={asked !== null} onClick={() => void answer(key, rows, yes)}><Waits on={asked === key} failed={null}>{words}</Waits></button>
  )
  return (
    <section className="person-new db-card" aria-label="New since then" {...focusHome}>
      <div className="person-row">
        <h3>{later.length} new since then</h3>
        {later.length > 1 && <>{press('all', later, true, 'Share all')}{press('none', later, false, 'None')}</>}
      </div>
      <ul>
        {later.map((l) => (
          <li key={l.id} className="person-row">
            <Icon name={l.kind === 'channel' ? 'hash' : 'thread'} size={18} />
            <span><b dir="auto">{l.name}</b>{l.in && <small>In {inSentence(l.in)}</small>}</span>
            {press(`yes ${l.id}`, [l], true, 'Share', l.name)}{press(`no ${l.id}`, [l], false, 'No', l.name)}
          </li>
        ))}
      </ul>
      {failed && <FormError>That was not saved. Try again.</FormError>}
    </section>
  )
}

/** Stopped, and still in its place while it can be undone: `at` is where it stood. */
type Kept<T> = { row: T; at: number; undo: string; until: number }
function useStops<T extends { id: string }>(rows: T[], ask: (row: T) => Promise<Undoing>, read: () => Promise<void>) {
  const [kept, setKept] = useState<Kept<T>[]>([])
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set())
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set())
  const mark = (id: string, on: boolean) => (was: ReadonlySet<string>) => { const now = new Set(was); if (on) now.add(id); else now.delete(id); return now }
  const stopped = new Map(kept.map((k) => [k.row.id, k]))
  const shown = rows.filter((r) => !stopped.has(r.id))
  for (const k of [...kept].sort((a, b) => a.at - b.at)) shown.splice(k.at, 0, k.row)
  const stop = async (row: T) => {
    const at = shown.indexOf(row)
    setBusy(mark(row.id, true))
    setFailed(mark(row.id, false))
    // Stopped already, in another window of his: the page only did not know.
    const done = await ask(row).catch((e) => (e instanceof ApiError && e.status === 404 ? 'gone' as const : null))
    if (done === 'gone') await read()
    setBusy(mark(row.id, false))
    if (done === 'gone') return
    if (done) setKept((was) => [...was, { row, at, undo: done.undo, until: performance.now() + done.undo_ms }])
    else setFailed(mark(row.id, true))
  }
  // Read first, so the line does not go and come: undone, and also when its time is over, as the event may not have come.
  const over = async (id: string) => {
    await read()
    setKept((was) => was.filter((k) => k.row.id !== id))
  }
  return { shown, stopped, busy, failed, stop, over }
}

function Shares({ shares, read, children: none }: { shares: PersonShare[]; read: () => Promise<void>; children: ReactNode }) {
  const { shown, stopped, busy, failed, stop, over } = useStops(shares, (s) => personApi.stop(s.id), read)
  if (!shown.length) return none
  return (
    <ul className="person-shares db-card" aria-label="Shared" {...focusHome}>
      {shown.map((s) => {
        const k = stopped.get(s.id)
        return <Share key={s.id} share={s} kept={k} busy={busy.has(s.id)} failed={failed.has(s.id)} read={read} onStop={() => void stop(s)} onOver={() => void over(s.id)} />
      })}
    </ul>
  )
}

const KIND = { category: 'folder', channel: 'hash', thread: 'thread' } as const
const since = (from: number | null) => {
  if (from === null) return 'everything so far'
  return `from ${nearDay(from) === 'Today' ? 'today' : dayMonth(from)} on`
}

function Share({ share: s, kept, busy, failed, read, onStop, onOver }: { share: PersonShare; kept?: Kept<PersonShare>; busy: boolean; failed: boolean; read: () => Promise<void>; onStop: () => void; onOver: () => void }) {
  const [open, setOpen] = useState(false)
  // Down to one thread, an open list stays open: the Undo of those he stopped stands in it.
  const items = s.items && (s.items.length > 1 || open) ? s.items : null
  const words = sideBySide([s.in && `In ${s.in}`, s.count !== null && s.of !== null && `${s.count} of ${count(s.of, 'channel')}`, since(s.from), s.files ? 'with files' : 'no files'])
  const said = <><b dir="auto">{s.name}</b><small>{words.charAt(0).toUpperCase() + words.slice(1)}</small></>
  return (
    <li>
      <div className="person-row">
        <Icon name={KIND[s.kind]} size={18} />
        {kept ? <Stopped name={s.name} kept={kept} onOver={onOver} /> : <>
          {items ? <button type="button" className="person-more" aria-expanded={open} onClick={() => setOpen(!open)}><span>{said}</span><Icon name="chevron" size={16} /></button> : <span>{said}</span>}
          <StopButton aria-label={`Stop sharing: ${s.name}`} disabled={busy} on={busy} onClick={onStop}>Stop sharing</StopButton>
        </>}
      </div>
      {failed && <FormError>{inSentence(s.name)} is still shared. Try again.</FormError>}
      {items && open && !kept && <Items share={s.id} items={items} read={read} onLast={onStop} />}
    </li>
  )
}

/** Several threads that were shared in one press: each can go alone. */
function Items({ share, items, read, onLast }: { share: string; items: { id: string; name: string }[]; read: () => Promise<void>; onLast: () => void }) {
  const { shown, stopped, busy, failed, stop, over } = useStops(items, (i) => personApi.stop(share, i.id), read)
  return (
    <ul className="person-items">
      {shown.map((i) => {
        const k = stopped.get(i.id)
        return (
          <li key={i.id}>
            <div className="person-row">
              {k ? <Stopped name={i.name} kept={k} onOver={() => void over(i.id)} /> : <>
                <span><b dir="auto">{i.name}</b></span>
                <StopButton aria-label={`Stop sharing: ${i.name}`} disabled={busy.has(i.id)} on={busy.has(i.id)} onClick={() => (items.length > 1 ? void stop(i) : onLast())}>Stop sharing</StopButton>
              </>}
            </div>
            {failed.has(i.id) && <FormError>{inSentence(i.name)} is still shared. Try again.</FormError>}
          </li>
        )
      })}
    </ul>
  )
}

function Stopped<T>({ name, kept, onOver }: { name: string; kept: Kept<T>; onOver: () => void }) {
  const { undo, notBack, back } = useUndoTime(kept.until, () => personApi.undo(kept.undo))
  const button = useRef<HTMLButtonElement>(null)
  // It takes the place of the button he pressed.
  useEffect(() => { if (document.activeElement === document.body) button.current?.focus({ preventScroll: true }) }, [])
  useEffect(() => { if (undo === 'done' || (undo === null && !notBack)) onOver() }, [undo, notBack])
  return <>
    <span role="status"><b dir="auto">{name}</b><small>{notBack ? (undo ? 'That was not undone. Try again.' : 'That could not be undone. Share it again.') : 'No longer shared'}</small></span>
    {undo !== null && <button ref={button} type="button" className="button" aria-label={`Undo: ${name}`} disabled={undo !== 'may'} onClick={() => void back()}>Undo</button>}
  </>
}
