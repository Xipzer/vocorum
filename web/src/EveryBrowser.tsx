// "Ask every browser to pair": the hub's own computer opens Vocorum with no sign-in until then, and no terminal opens on
// such a hub (src/local-access.ts). One press in place of two commands, on the Terminal page and in Setup and health.
// Said first: that browser asks for a code too, where the code comes from, and what he wrote there and did not send, which
// stays at the old address. The new one is said after the press.
import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, api, type LocalAccess } from './api.ts'
import { CommandLine } from './CommandLine.tsx'
import { Confirm } from './Confirm.tsx'
import { Dialog } from './Dialog.tsx'
import { ConfirmElsewhere, useConfirmers } from './elsewhere.tsx'
import { FormError } from './ErrorNote.tsx'
import { because } from './failure.ts'
import { saysAwayItself } from './hub-away.ts'
import { appCan, native } from './native.ts'
import { sessionActions } from './session-actions.ts'
import { sendWhatWaits, staysHere, type StaysHere } from './stays-here.ts'
import { confirmed } from './step-up.ts'
import { useStore } from './store.ts'
import { WaitLine } from './WaitRing.tsx'

/** The hub's word for it, and the app's for the confirm. */
const FEATURE = 'close-local-access', ROUTE = '/client/setup/local-access'
const LOOK_MS = 1000, NETWORK_LOOK_MS = 5000

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`
const nothing: StaysHere = { waits: 0, failed: 0, drafts: 0 }

/** `lead`: what stands before it. `commands`: what does the same on the hub's computer, for a hub or an app that cannot. `onClosed`: the hub is back, and every browser pairs. */
export function EveryBrowser({ lead, className, commands, onClosed }: { lead: string; /** Of its words. */ className: string; commands: string[]; onClosed: () => void }) {
  const offered = useStore((d) => d.state?.features?.includes(FEATURE) === true)
  const { here: confirms } = useConfirmers()
  const [at, setAt] = useState<LocalAccess | null>(null)
  const [unread, setUnread] = useState(false)
  const [asking, setAsking] = useState(false)
  const [stuck, setStuck] = useState(false)
  const asked = useRef(false)
  // That browser itself: what it asked for has begun. `back`: the hub runs again, and lets it in no more.
  const [ended, setEnded] = useState<{ at: LocalAccess; back: boolean } | null>(null)
  const read = useCallback(() => api.localAccess().then((now) => {
    // It was asked to start again and still runs as it was: the button is there once more.
    if (now.state === 'open') setEnded(null)
    if (now.state === 'open' && asked.current) setStuck(true)
    // Closed before he asked for anything: what is missing is something else, which the commands name.
    if (now.state === 'closed' && asked.current) onClosed()
    else asked.current = now.state === 'closing'
    setAt(now)
    setUnread(false)
  }, (e) => {
    if (e instanceof ApiError && e.status === 403) setEnded((was) => was && { ...was, back: true })
    setUnread(true)
  }), [])
  useEffect(() => { if (offered) void read() }, [offered, read])
  const closing = at?.state === 'closing', closed = at?.state === 'closed', cutOff = at?.state === 'open' && at.needs === 'network'
  useEffect(() => {
    if ((!closing && !cutOff) || ended?.back) return
    const timer = window.setInterval(() => void read(), closing ? LOOK_MS : NETWORK_LOOK_MS)
    return () => window.clearInterval(timer)
  }, [closing, cutOff, ended?.back, read])
  const words = <p className={className}>{lead}</p>
  const byHand = <><p className={className}>{lead}{commands.length > 0 && ` On the hub's computer, run:`}</p>{commands.map((text) => <CommandLine key={text} text={text} />)}</>
  if (ended) return <>{words}<NewAddress {...ended} /></>
  if (!offered || (unread && !at) || (closed && !asked.current)) return byHand
  if (!at || closed) return words
  if (closing) return <>{words}<p className={className} role="status"><WaitLine>The hub starts again</WaitLine></p></>
  if (at.needs === 'network') return <p className={className}>{lead} Your devices can't reach this hub right now. Is Tailscale on?</p>
  if (at.needs) return <>
    <p className={className}>{lead} Add a device first, so that you can get back in.</p>
    <div className="every-browser"><button type="button" className="button success" onClick={() => sessionActions.settings?.('add-device')}>Add a device</button></div>
  </>
  if (!at.restarts || (at.confirm && confirms && native && !appCan(FEATURE))) return byHand
  if (at.confirm && !confirms) return <>{words}<div className="every-browser confirm-elsewhere"><ConfirmElsewhere url="#/x/terminal" verb="Confirm" /></div></>
  return <>
    {words}
    {stuck && <FormError>The hub did not start again. Try once more.</FormError>}
    <div className="every-browser"><button type="button" className="button success" onClick={() => setAsking(true)}>Ask every browser to pair</button></div>
    {asking && <Question at={at} onCancel={() => { setAsking(false); void read() }} onDone={(now) => { setAsking(false); setStuck(false); asked.current = true; setAt(now); if (now.here) setEnded({ at: now, back: false }) }} />}
  </>
}

const codeFrom = (device: string) => <p>The code: on <b>{device}</b>, Settings, Devices, Add a device.</p>

function Question({ at, onCancel, onDone }: { at: LocalAccess; onCancel: () => void; onDone: (now: LocalAccess) => void }) {
  const [left, setLeft] = useState<StaysHere | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  // What he was told stays behind although it could have gone: the next press leaves it.
  const [leaves, setLeaves] = useState(0)
  useEffect(() => { if (at.here) void staysHere().then(setLeft, () => setLeft(nothing)) }, [at.here])
  // Cancel, Back and Escape take the question away, and what was still going then goes on alone.
  const said = useRef<HTMLParagraphElement>(null)
  const calledOff = () => !said.current || said.current.closest('[data-leaving]') !== null
  const press = async () => {
    setProblem(null)
    try {
      if (!at.here) return onDone(await confirmed<LocalAccess>(`${ROUTE}/confirm`, { action: 'close' }, { route: `${ROUTE}/close`, method: 'POST' }))
      const now = await sendWhatWaits(leaves ? 5_000 : 60_000)
      if (calledOff()) return null
      setLeft(now)
      if (now.waits > leaves) {
        setLeaves(now.waits)
        setProblem(`${plural(now.waits, 'message')} did not go. Press again to leave ${now.waits === 1 ? 'it' : 'them'} here.`)
        return false
      }
      const device = at.device!.id
      onDone(at.confirm ? await confirmed<LocalAccess>(`${ROUTE}/confirm`, { action: 'close' }, { route: `${ROUTE}/close`, method: 'POST', body: { device } }) : await api.closeLocalAccess(device))
    } catch (e) {
      if (e instanceof Error && /^(NotAllowed|Abort)Error$/.test(e.name)) return null
      setProblem(because('Nothing changed.', e))
      return false
    }
  }
  const stays = left ? [left.drafts && plural(left.drafts, 'draft'), left.failed && plural(left.failed, 'failed message')].filter(Boolean).join(' and ') : ''
  return (
    <Confirm title="Ask every browser to pair?" action="Ask every browser" onCancel={onCancel} onConfirm={press}>
      {at.here
        ? <p ref={said}>This browser asks for a code too. You get it on <b>{at.device!.name}</b>: Settings, Devices, Add a device.</p>
        : <p>The browser on the hub's computer asks for a code too. You get it here: Settings, Devices, Add a device.</p>}
      {stays && <p className="every-browser-stays">{stays} here will be out of reach. Copy {left!.drafts + left!.failed === 1 ? 'it' : 'them'} first.</p>}
      <FormError>{problem}</FormError>
    </Confirm>
  )
}

/** This browser's address lets nobody in any more: where it goes on, and with what. */
function NewAddress({ at, back }: { at: LocalAccess; back: boolean }) {
  useEffect(saysAwayItself, [])
  return (
    <Dialog title="This browser needs a code now" bare className="confirm-card" layer="confirm-layer" exit={0} onClose={() => {}}>
      <h2>This browser needs a code now</h2>
      <p>Open Vocorum here at its new address.</p>
      {at.device && codeFrom(at.device.name)}
      {at.opens_at && <CommandLine text={at.opens_at} />}
      <div className="modal-footer">
        {back ? <a className="button success" href={at.opens_at ?? undefined}>Open it</a> : <WaitLine>The hub starts again</WaitLine>}
      </div>
    </Dialog>
  )
}
