// Share with… (R170): one dialog for a thread, several picked ones, a channel and a whole category. Who, from when,
// files. It starts with the careful choice, so with the last guest it is two presses. The hub counts and
// decides everything; the page adds up what he has ticked.

import { useEffect, useRef, useState } from 'react'
import { api } from '../api.ts'
import { Avatar } from '../Avatar.tsx'
import { Dialog } from '../Dialog.tsx'
import { FormError } from '../ErrorNote.tsx'
import { NotLoaded } from '../NotLoaded.tsx'
import { haptic } from '../haptics.ts'
import { useWhenBack } from '../hub-away.ts'
import { Icon } from '../icons.tsx'
import { PageWaits } from '../LoadingRows.tsx'
import { isPrivate } from '../perms.ts'
import { store } from '../store.ts'
import { Switch } from '../Switch.tsx'
import { numberText } from '../time-format.ts'
import { Waits } from '../WaitRing.tsx'
import { GuestCode } from './GuestCode.tsx'
import { mayShare, shareApi, shareHost, type Found, type NewGuest, type ShareLook, type SharePerson, type ShareTarget } from './guests.ts'
import { inSentence } from '../direction.ts'

const count = (n: number, one: string) => `${numberText(n)} ${one}${n === 1 ? '' : 's'}`
const both = (parts: Array<string | false>, last = 'and') => {
  const said = parts.filter((part) => part !== false && part !== '').map((part) => inSentence(part as string))
  return said.length < 2 ? said.join('') : `${said.slice(0, -1).join(', ')} ${last} ${said.at(-1)}`
}
const sum = <T,>(rows: T[], of: (row: T) => number) => rows.reduce((n, row) => n + of(row), 0)
/** Among the people: somebody who is not here yet. */
const NEW = 'new'
const total = (found: Found[]) => ({ keys: sum(found, (f) => f.keys), places: sum(found, (f) => f.places), friends: sum(found, (f) => f.friends), names: [...new Set(found.flatMap((f) => f.names))] })

/** Mounted once. */
export function ShareHost() {
  const [asked, setAsked] = useState<{ target: ShareTarget; userId?: string } | null>(null)
  useEffect(() => (shareHost((target, userId) => { if (mayShare()) setAsked({ target, userId }) }), () => shareHost(null)), [])
  return asked && <ShareWith {...asked} onClose={() => setAsked(null)} />
}

/** An answer of the hub for as long as this is open: null while it is on its way, false when none came. */
function useAnswer<T>(ask: ((signal: AbortSignal) => Promise<T>) | null) {
  const [answer, setAnswer] = useState<T | null | false>(null)
  const [turn, setTurn] = useState(0)
  const on = ask !== null
  useEffect(() => {
    if (!ask) return
    const stop = new AbortController()
    setAnswer(null)
    ask(stop.signal).then((a) => { if (!stop.signal.aborted) setAnswer(() => a) }, () => { if (!stop.signal.aborted) setAnswer(false) })
    return () => stop.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, turn])
  const again = () => setTurn((n) => n + 1)
  useWhenBack(on && answer === false, again)
  return [answer, again] as const
}

function ShareWith({ target, userId, onClose }: { target: ShareTarget; userId?: string; onClose: () => void }) {
  const [look, again] = useAnswer((signal) => shareApi.look(target, signal))
  const title = `Share ${target.kind === 'thread' && target.ids.length > 1 ? target.name : `“${inSentence(target.name)}”`}`
  if (look && look.items.length) return <Choices key={target.ids.join()} target={target} title={title} look={look} userId={userId} onClose={onClose} />
  return (
    <Dialog title={title} className="share-with" onClose={onClose} footer={(close) => <button type="button" className="button" onClick={close}>Close</button>}>
      {look === null ? <PageWaits label="Loading" /> : look === false ? <NotLoaded retry={again} meanwhile={<PageWaits label="Loading" />}>Couldn’t load who can read it.</NotLoaded>
        : <p>{look.refused.length ? `${look.refused.length > 1 ? 'Private threads' : 'A private thread'} cannot be shared.` : 'There is nothing in it to share.'}</p>}
    </Dialog>
  )
}

function Choices({ target, title, look, userId, onClose }: { target: ShareTarget; title: string; look: ShareLook; userId?: string; onClose: () => void }) {
  // Whoever sees all of it anyway, as a member with full access, is no choice. The hub names the guest he shared with
  // last first: with him it is two presses.
  const [known, setKnown] = useState(look.people)
  const people = known.filter((p) => p.guest || !p.sees)
  const [who, setWho] = useState<string>(() => (people.find((p) => p.id === userId) ?? people.find((p) => !p.sees) ?? people[0])?.id ?? NEW)
  const [name, setName] = useState('')
  const [made, setMade] = useState<NewGuest | null>(null)
  // Not ticked at first: what is private among the channels of a category.
  const [left, setLeft] = useState<ReadonlySet<string>>(() => new Set(target.kind !== 'category' ? [] : look.items.filter((i) => { const c = store.channel(i.id); return c && isPrivate(c) }).map((i) => i.id)))
  const [from, setFrom] = useState<'now' | 'start'>('now')
  const [files, setFiles] = useState(false)
  const [looking, setLooking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Searched once, the first time he picks it.
  const past = useRef(false)
  past.current ||= from === 'start'
  const [found, search] = useAnswer(past.current ? (signal) => shareApi.found(target, signal) : null)
  const typed = name.trim(), fresh = who === NEW
  const taken = fresh && known.some((p) => p.name.toLowerCase() === typed.toLowerCase())
  const person = fresh ? { id: NEW, name: typed || 'Someone new', guest: true, sees: false } : people.find((p) => p.id === who)
  const items = look.items.filter((i) => !left.has(i.id))
  const messages = sum(items, (i) => i.messages), attached = sum(items, (i) => i.files)
  const inIt = found && total(found.items.filter((f) => !left.has(f.id)))
  const sees = person?.sees === true
  const ready = Boolean(person) && (!fresh || (typed !== '' && !taken)) && !sees && items.length > 0 && !busy && (from === 'now' || found !== null)
  // Made and shared, and only the answer was lost: another press would make a second one of him. He is asked for again,
  // with a new code.
  const unsure = useRef(false)
  const madeStill = async () => {
    const now = await shareApi.look(target, AbortSignal.timeout(10_000)).catch(() => null)
    // The hub does not answer that either: the next press asks this first.
    unsure.current = !now
    const one = now?.people.find((p) => p.guest && p.sees && p.name === typed && !known.some((k) => k.id === p.id))
    const code = one && await api.welcome(one.id).catch(() => null)
    // Without a code he stands among the people, and the name says that he is here.
    if (one && !code) return setKnown(now!.people), 'here' as const
    return one && code ? { person: { ...code, id: one.id, name: one.name } } : null
  }
  const share = async (close: () => void) => {
    if (!person || !ready) return
    setBusy(true)
    setError(null)
    const before = fresh && unsure.current ? await madeStill() : null
    const done = before ?? (fresh && unsure.current ? null : await shareApi.share({
      ...(fresh ? { new_name: typed } : { user_id: person.id }), kind: target.kind === 'category' ? 'channel' : target.kind, ids: items.map((i) => i.id), from, files,
      ...(target.kind === 'category' && { category_id: target.ids[0]! }),
    }).catch(() => null) ?? (fresh ? await madeStill() : null))
    setBusy(false)
    if (done === 'here') return
    if (!done) return setError('Not shared. Try again.')
    if (done.person) return setMade(done.person)
    store.notice(`Shared with ${person.name}`)
    close()
  }
  if (made) return <GuestCode {...made} onClose={onClose} />
  const things = target.kind === 'category' ? count(items.length, 'channel') : null
  return (
    <>
      <Dialog title={title} className="share-with" onClose={onClose} onSubmit={(close) => void share(close)} footer={(close) => <>
        <button type="button" className="button" onClick={close}>Cancel</button>
        <button type="submit" className="button success" disabled={!ready}><Waits on={busy} failed={!!error}>{things ? `Share ${things}` : person ? `Share with ${inSentence(person.name)}` : 'Share'}</Waits></button>
      </>}>
        <People people={people} who={who} onPick={setWho} />
        {look.refused.length > 0 && <p>{count(look.refused.length, 'private thread')} left out: {look.refused.length > 1 ? 'they cannot' : 'it cannot'} be shared.</p>}
        {fresh && (
          <label className="field">
            <span className="field-label">Name</span>
            <input dir="auto" value={name} maxLength={32} autoFocus autoComplete="off" onChange={(e) => setName(e.target.value)} />
            {taken && <span className="field-description" role="status">{inSentence(typed)} is here already.</span>}
          </label>
        )}
        {!person ? null : sees ? <p>{inSentence(person.name)} sees {things ? 'these' : 'this'} already.</p> : <>
          {target.kind === 'category' && (
            <div className="share-part" role="group" aria-label={`Channels in ${target.name}`}>
              <h3>Channels in {inSentence(target.name)}</h3>
              {look.items.map((i) => {
                const keys = from === 'start' && found ? found.items.find((f) => f.id === i.id)?.keys : 0
                return <Tick key={i.id} label={`# ${inSentence(i.name)}`} note={[count(i.threads ?? 0, 'thread'), keys ? `${count(keys, 'key')} found` : ''].filter(Boolean).join(' · ')} on={!left.has(i.id)}
                  onChange={(on) => setLeft((was) => { const now = new Set(was); if (on) now.delete(i.id); else now.add(i.id); return now })} />
              })}
            </div>
          )}
          <div className="share-part">
            <h3>Starting</h3>
            <div className="segmented share-from" role="radiogroup" aria-label="Starting">
              {([['now', 'From now on'], ['start', 'Everything so far']] as const).map(([id, label]) => (
                <label key={id} className="segment">
                  <input type="radio" name="share-from" value={id} checked={from === id} onChange={() => { haptic('selection'); setFrom(id) }} />
                  <span>{label}</span>
                </label>
              ))}
            </div>
            {from === 'start' && <InIt found={inIt} who={person.name} messages={messages} onLook={() => setLooking(true)} onAgain={search} />}
          </div>
          <div className="share-row">
            <span><b>Files and pictures</b>{files && <small>{inSentence(person.name)} sees them whole</small>}</span>
            <Switch label="Files and pictures" checked={files} onChange={setFiles} />
          </div>
          {target.kind !== 'thread' && <p>{target.kind === 'category' ? 'Channels and threads' : 'Threads'} added later stay hidden until you say yes.</p>}
        </>}
        <FormError>{error}</FormError>
      </Dialog>
      {looking && inIt && person && <Look name={target.name} who={person.name} found={inIt} messages={messages} attached={attached} files={files} onClose={() => setLooking(false)} />}
    </>
  )
}

function People({ people, who, onPick }: { people: SharePerson[]; who: string; onPick: (id: string) => void }) {
  return (
    <div className="share-people" role="radiogroup" aria-label="Share with">
      {people.map((p) => (
        <label key={p.id} className="share-person">
          <input type="radio" name="share-who" value={p.id} checked={who === p.id} onChange={() => { haptic('selection'); onPick(p.id) }} />
          <Avatar id={p.id} name={p.name} size="inline" />
          <span dir="auto">{p.name}</span>
        </label>
      ))}
      <label className="share-person">
        <input type="radio" name="share-who" value={NEW} checked={who === NEW} onChange={() => { haptic('selection'); onPick(NEW) }} />
        <Icon name="plus" size={18} />
        <span>Someone new</span>
      </label>
    </div>
  )
}

function Tick({ label, note, on, onChange }: { label: string; note: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className={`share-row settings-radio modal-check${on ? ' on' : ''}`}>
      <input type="checkbox" checked={on} onChange={(e) => { haptic('selection'); onChange(e.target.checked) }} />
      <span><b dir="auto">{label}</b><small>{note}</small></span>
      <i className="settings-dot" aria-hidden="true">{on && <Icon name="tick" size={14} />}</i>
    </label>
  )
}

type Total = ReturnType<typeof total>
function InIt({ found, who, messages, onLook, onAgain }: { found: Total | null | false; who: string; messages: number; onLook: () => void; onAgain: () => void }) {
  if (found === null) return <p role="status">Looking through {count(messages, 'message')}…</p>
  const warns = found && both([found.places > 0 && `${found.places} address${found.places === 1 ? '' : 'es'}`, found.names.length > 0 && `${both(found.names)} by name`])
  const covered = found && found.keys > 0 && ` ${count(found.keys, 'key')} ${found.keys === 1 ? 'stays' : 'stay'} covered.`
  return (
    <div className={`share-found${warns || found === false ? ' warns' : ''}`} role="status">
      <span>{found === false ? 'It could not be looked through.' : <>{inSentence(who)} gets {messages === 1 ? 'the one message' : `all ${count(messages, 'message')}`}{warns && `, with ${warns}`}.{covered}</>}</span>
      {found === false ? <button type="button" className="button" onClick={onAgain}>Try again</button> : (warns || covered) && <button type="button" className="button" onClick={onLook}>Look</button>}
    </div>
  )
}

/** What the search found, by kind. Nothing is chosen here. */
function Look({ name, who, found, messages, attached, files, onClose }: { name: string; who: string; found: Total; messages: number; attached: number; files: boolean; onClose: () => void }) {
  const seen = `${inSentence(who)} will see these`
  const rows: Array<[string, string, string] | false> = [
    found.keys > 0 && ['Keys and passwords', count(found.keys, 'place'), 'Covered'],
    found.places > 0 && ['Addresses, phone and email', count(found.places, 'place'), seen],
    found.friends > 0 && ['Friends by name', `${count(found.friends, 'place')} · ${found.names.map(inSentence).join(', ')}`, seen],
    attached > 0 && ['Files and pictures', count(attached, 'file'), files ? seen : 'Hidden'],
  ]
  return (
    <Dialog title={`What is in ${inSentence(name)}`} sub={`Found in ${count(messages, 'message')}.`} className="share-with" onClose={onClose} footer={(close) => <button type="button" className="button primary" onClick={close}>Done</button>}>
      {rows.map((row) => row && <div key={row[0]} className="share-row"><span><b>{row[0]}</b><small>{row[1]}</small></span><small>{row[2]}</small></div>)}
      <p>This finds the usual shapes, not everything. Files are not looked into.</p>
    </Dialog>
  )
}
