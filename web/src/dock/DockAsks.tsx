// On a device that may confirm for others: a computer of his that cannot confirm by itself asks here (dock-protocol
// 6e). The hub writes all that is shown, but a device's own name and kind; he types the two digits that computer shows.

import { useEffect, useRef, useState } from 'react'
import { ApiError, call } from '../api.ts'
import { Dialog } from '../Dialog.tsx'
import { FormError } from '../ErrorNote.tsx'
import { appCan, invoke, native } from '../native.ts'
import { confirmed } from '../step-up.ts'
import { store, useStore } from '../store.ts'
import { dateTime, machineLabel } from '../text.ts'
import { Waits } from '../WaitRing.tsx'
import { inSentence, sideBySide } from '../direction.ts'

type Facts = { id: string; name: string; kind: string; signed_in: number }
export type Page = { act: string; hub?: string; makes_own?: true; docks?: Array<{ own: true } | { hub: string | null }>; devices?: Array<Facts & { in_dock: boolean }>; unknown?: number; left_out?: Facts[] }
export type Asked = { id: string; from: Facts; page: Page; seconds: number }

// Named, never "this device": that would be the one he holds.
const named = (page: Page) => sideBySide((page.devices ?? []).map((d) => d.name), ' and ') || 'a device'

const ACTS: Record<string, (from: string, page: Page) => string> = {
  key: (from) => `Set up docked chats on ${from}`,
  unlock: (from) => `Open the docked chats on ${from}`,
  invite: () => 'Invite someone to a docked chat',
  accept: (_, page) => `Dock with the hub at ${page.hub}`,
  own: () => 'Join your own devices for docked chats',
  add: (_, page) => `Add ${named(page)} to your docked chats, with everything written there`,
  remove: (_, page) => `Remove ${named(page)} from your docked chats`,
  repair: () => 'Make a docked chat anew, with these devices of yours',
  open: () => 'Open your docked chats again without word from these devices',
}

/** What the press would do, line by line. Reviewer's conditions for this page: which docks, a device the hub does not
    know, the group that is made along with it, and when each device signed in. */
export function askLines(page: Page): string[] {
  const out: string[] = []
  const docks = page.docks?.map((d) => 'own' in d ? 'your own devices' : `the chat with ${d.hub ?? 'a hub without an address'}`)
  if (docks?.length) out.push(`In: ${sideBySide(docks, ', ')}.`)
  if (page.unknown) {
    const n = page.unknown === 1 ? 'One device' : `${page.unknown} devices`
    out.push(page.act === 'remove' ? `${n} named here ${page.unknown === 1 ? 'is' : 'are'} not known to this hub.` : page.act === 'repair' ? `${n} of the other person or signed out.` : `${n} not known to this hub.`)
  }
  if (page.makes_own) out.push('It also joins your own devices for docked chats.')
  return out
}

const Device = ({ d, out }: { d: Facts; out?: boolean }) => (
  <li className="dock-device"><span><b dir="auto">{d.name}</b><span>{`${machineLabel(d.kind)} · signed in ${dateTime(d.signed_in)}${out ? ' · left out' : ''}`}</span></span></li>
)

export function DockAsks() {
  const on = useStore((d) => d.state?.hub_owner === true && d.state.features?.includes('dock-v1') === true) && (!native || appCan('dock-answer'))
  const [asks, setAsks] = useState<Asked[]>([])
  // The one he is answering, or whose end he has not read yet: it stays when the hub no longer names it.
  const kept = useRef<string | null>(null)
  // Closed without an answer: it stands at the hub until it runs out, and is not brought before him again unasked.
  const [aside, setAside] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    if (!on) return
    let live = true
    // A device that may not confirm for others is refused here, and shows nothing.
    const look = () => void call<{ asks: Asked[] }>('/client/docks/asks').then((r) => { if (live) setAsks((had) => [...had.filter((a) => a.id === kept.current && !r.asks.some((b) => b.id === a.id)), ...r.asks]) }, () => {})
    look()
    // The hub says when a request begins or ends; after a break in the line it is asked anew.
    const off = store.onEvent((t) => { if (t === 'DOCK_ASK' || t === 'RESYNC') look() })
    return () => { live = false; off() }
  }, [on])
  const ask = asks.find((a) => !aside.has(a.id))
  const put = (id: string) => {
    if (kept.current === id) kept.current = null
    setAside((had) => new Set([...had, id]))
    store.notice('Not answered yet', { label: 'Answer', run: () => {
      // How long it still has is the hub's to say, and whether it is there at all.
      void call<{ asks: Asked[] }>('/client/docks/asks').then((r) => {
        setAsks(r.asks)
        setAside((had) => new Set([...had].filter((one) => one !== id)))
        if (!r.asks.some((a) => a.id === id)) store.fail('This request is over.')
      }, store.failed)
    } }, { plain: true })
  }
  return ask ? <AskDialog key={ask.id} ask={ask} kept={kept} onAside={() => put(ask.id)} onDone={() => setAsks((all) => all.filter((a) => a.id !== ask.id))} /> : null
}

function AskDialog({ ask, kept, onAside, onDone }: { ask: Asked; kept: React.RefObject<string | null>; onAside: () => void; onDone: () => void }) {
  const [digits, setDigits] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [over, setOver] = useState(false)
  const { page, from } = ask
  const url = `/client/docks/asks/${ask.id}`
  const no = () => { onDone(); void call(url, { method: 'DELETE' }).catch(() => {}) }
  useEffect(() => { kept.current = busy || over ? ask.id : null }, [busy, over])
  // One that runs out ends without a word from the hub.
  useEffect(() => {
    const timer = window.setTimeout(() => { if (kept.current !== ask.id) onDone() }, ask.seconds * 1000)
    return () => window.clearTimeout(timer)
  }, [])
  const yes = async () => {
    kept.current = ask.id
    setBusy(true)
    setError(null)
    try {
      // The app signs with its own key and makes both calls itself, as for every confirm.
      if (native) await invoke('dock_answer', { id: ask.id, digits })
      else await confirmed(`${url}/passkey`, { digits }, { route: url, method: 'POST' })
      onDone()
    } catch (e) {
      const { code = '', detail } = (e ?? {}) as { code?: string; detail?: string }
      const status = e instanceof ApiError ? e.status : Number(/^hub-(\d+)$/.exec(code)?.[1] ?? 0)
      // One wrong number ends the request at the hub. Over can also mean that an earlier try did count: never "failed".
      if (status === 403 || status === 404 || status === 410) { setOver(true); setError(status === 403 ? `That is not the number on ${from.name}. Start there again.` : 'This request is over.') }
      else if (code === 'hub-away') setError('Your hub can’t be reached. Try again.')
      // His own no, a locked sign-in key or a device without an approval key: only the app knows which, so its words stand.
      else setError((code === 'not-confirmed' && detail) || 'Not confirmed.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog title={`${inSentence(from.name)} asks you to confirm`} className="dock-dialog dock-ask" onClose={over ? onDone : onAside} onSubmit={() => { if (!over && digits.length === 2 && !busy) void yes() }}
      footer={over ? <button type="button" className="button" onClick={onDone}>Close</button> : <>
        <button type="button" className="button danger" disabled={busy} onClick={no}>That wasn’t me</button>
        <button className="button success" disabled={digits.length !== 2} aria-disabled={busy || undefined}><Waits on={busy} failed={!!error}>Confirm</Waits></button>
      </>}>
      <p className="dock-act">{(ACTS[page.act] ?? (() => 'Change your docked chats'))(from.name, page)}</p>
      {askLines(page).map((l) => <p key={l}>{l}</p>)}
      <ul>
        {page.devices?.map((d) => <Device key={d.id} d={d} />)}
        {page.left_out?.map((d) => <Device key={d.id} d={d} out />)}
      </ul>
      {!over && <label className="field"><span className="field-label">{`The number on ${inSentence(from.name)}`}</span>
        <input className="num" inputMode="numeric" autoFocus autoComplete="off" value={digits} onChange={(e) => setDigits(e.target.value.replace(/\D/g, '').slice(0, 2))} />
      </label>}
      <p className="dock-from">{`${inSentence(from.name)}: ${machineLabel(from.kind)}, signed in ${dateTime(from.signed_in)}`}</p>
      <FormError>{error}</FormError>
    </Dialog>
  )
}
