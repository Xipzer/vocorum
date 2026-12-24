// "Add a computer" (Machines): one line to paste on another computer of his and a code to type there (src/add-computer.ts).
// And the line above his own card that tells of a computer that was added, or can be now, on every device of his: it is
// what says so if it was not he.

import { useEffect, useRef, useState } from 'react'
import { api, type AddedComputer, type ComputerLine, type ComputersPage } from './api.ts'
import { CommandLine } from './CommandLine.tsx'
import { Confirm } from './Confirm.tsx'
import { Dialog } from './Dialog.tsx'
import { Icon } from './icons.tsx'
import { LoadingMark } from './LoadingRows.tsx'
import { appCan, native } from './native.ts'
import { Feedback, useFeedback } from './SettingsKit.tsx'
import { thisSystem } from './SettingsPeople.tsx'
import { confirmed } from './step-up.ts'
import { sessionActions } from './session-actions.ts'
import { store, useStore } from './store.ts'
import { clock, dateTime } from './text.ts'
import { isMobile } from './viewport.ts'
import { Waits, WaitLine } from './WaitRing.tsx'

export const ADD_COMPUTER_FEATURE = 'add-computer-v1'
const NONE = { line: null, added: [] }
export const useAddsComputers = () => useStore((d) => d.state?.hub_owner === true && d.state.features?.includes(ADD_COMPUTER_FEATURE) === true)
const WARNING = 'Only for your own computers. The agents of every computer you add can run commands on the others.'

function useRemoval() {
  const [busy, setBusy] = useState(false)
  const feedback = useFeedback()
  return {
    busy, failed: feedback.text,
    remove: (name: string, then: () => void = () => {}) => {
      setBusy(true)
      void feedback.run(async () => { await api.removeComputer(name); then() }).finally(() => setBusy(false))
    },
  }
}

function Remove({ name, onClose }: { name: string; onClose: () => void }) {
  const { busy, failed, remove } = useRemoval()
  return (
    <Confirm title={`Remove ${name}?`} action={busy ? 'Removing' : 'Remove'} danger onCancel={onClose} onConfirm={() => { if (!busy) remove(name, onClose) }}>
      <p>From now on its agent gets no messages and can run nothing on your other computers. Its channels and messages stay. To take the programs off that computer too, run there: vocorum uninstall --yes</p>
      <Feedback text={failed} />
    </Confirm>
  )
}

function Choice<T extends string>({ label, all, value, onChange }: { label: string; all: Array<{ id: T; label: string }>; value: T; onChange: (id: T) => void }) {
  const buttons = useRef<Array<HTMLButtonElement | null>>([])
  const move = (to: number) => { const next = (to + all.length) % all.length; onChange(all[next]!.id); buttons.current[next]?.focus() }
  return (
    <div className="segmented add-system" role="radiogroup" aria-label={label}>
      {all.map((o, i) => (
        <button key={o.id} ref={(el) => { buttons.current[i] = el }} type="button" role="radio" aria-checked={o.id === value} tabIndex={o.id === value ? 0 : -1} className="segment" onClick={() => onChange(o.id)}
          onKeyDown={(e) => { if (e.key === 'ArrowRight') move(i + 1); else if (e.key === 'ArrowLeft') move(i - 1) }}>{o.label}</button>
      ))}
    </div>
  )
}

export function AddComputer({ onClose }: { onClose: () => void }) {
  const now = useStore((d) => d.state?.computers) ?? NONE
  const [page, setPage] = useState<ComputersPage | null>(null)
  const [line, setLine] = useState<ComputerLine | null>(null)
  const [had, setHad] = useState<string[]>([])
  const [again, setAgain] = useState('')
  const [system, setSystem] = useState<'windows' | 'unix'>(() => (thisSystem() === 'windows' ? 'unix' : 'windows'))
  const [making, setMaking] = useState(false)
  const [removing, setRemoving] = useState<string | null>(null)
  const [time, setTime] = useState(Date.now())
  const loading = useFeedback(), feedback = useFeedback()
  const read = () => void loading.run(async () => setPage(await api.computers()))
  useEffect(read, [])
  useEffect(() => {
    if (!line) return
    const timer = window.setInterval(() => setTime(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [line])
  // The one that came by this line: his state hears it.
  const came = line && now.line?.id !== line.id ? now.added.find((c) => !had.includes(c.name)) : undefined
  const over = line !== null && !came && now.line?.id !== line.id && time > line.made + 3000
  const make = () => {
    if (making || !page) return
    setMaking(true)
    void feedback.run(async () => {
      const body = again ? { again } : {}
      setHad(now.added.map((c) => c.name))
      const made = page.confirm
        ? await confirmed<Omit<ComputerLine, 'made'>>('/client/computers/confirm', { action: 'add' }, { route: '/client/computers/line', method: 'POST', body })
        : await api.computerLine(body)
      setTime(Date.now())
      setLine({ ...made, made: Date.now() })
    }).finally(() => setMaking(false))
  }
  // Closed, the line stays: the other computer may be at its download, and the line above his card has the way back.
  const [ending, setEnding] = useState(false)
  const cancel = (leave: () => void) => {
    setEnding(true)
    void feedback.run(async () => { await api.endComputerLine(); leave() }).finally(() => setEnding(false))
  }
  const share = (text: string) => void navigator.share({ text }).catch((error) => {
    if (!(error instanceof DOMException && error.name === 'AbortError')) store.fail('Could not share the line. Copy it instead.')
  })
  const left = line ? Math.max(0, line.expires_at - time) : 0
  const can = !page?.confirm || !native || appCan('add-computer')
  const command = line && (system === 'windows' ? line.windows : line.unix)
  const open = line !== null && !came && !over && left > 0
  const foot = came ? came.connected && ((leave: () => void) => <button type="button" className="button primary" onClick={leave}>Done</button>)
    : open ? (leave: () => void) => <button type="button" className="button" disabled={ending} onClick={() => cancel(leave)}><Waits on={ending} failed={!!feedback.text}>Cancel</Waits></button>
      : page && !page.reach ? <button type="button" className="button primary" onClick={() => { onClose(); sessionActions.settings?.('add-device') }}>Let my devices connect</button>
        : page && can && <button type="button" className="button primary" disabled={making} onClick={make}><Waits on={making} failed={!!feedback.text}>{line ? 'Get a new code' : 'Get a code'}</Waits></button>
  return (
    <Dialog title="Add a computer" className="add-computer" onClose={onClose} footer={foot || undefined}>
      {!page ? (loading.text ? <><Feedback text={loading.text} /><button type="button" className="button small" onClick={read}>Try again</button></> : <LoadingMark />)
        : came ? (
          <p className="add-computer-came" role="status">{came.connected ? <WaitLine done>{came.name} is connected.</WaitLine> : <WaitLine>{came.name} was added. Its agent is starting</WaitLine>}</p>
        ) : open ? <>
          <Choice label="Its system" all={[{ id: 'windows', label: 'Windows' }, { id: 'unix', label: 'Mac or Linux' }]} value={system} onChange={setSystem} />
          <p>Run this in {system === 'windows' ? 'PowerShell' : 'the terminal'} on the other computer.</p>
          <CommandLine text={command!} />
          {isMobile() && typeof navigator.share === 'function' && <>
            <p>Send it only to yourself.</p>
            <button type="button" className="button add-computer-share" onClick={() => share(command!)}><Icon name="share" size={16} /> Share</button>
          </>}
          <p>It asks for this code, which works once.</p>
          <p className="settings-add-code"><code aria-label="Code">{line.code.slice(0, 3)} {line.code.slice(3)}</code> · {Math.floor(left / 60_000)}:{String(Math.floor(left / 1000) % 60).padStart(2, '0')} left</p>
          {!page.tailscale && <p className="add-computer-note">This line holds the address of the hub in your home network. If that ever changes, make a new line and paste it there: it needs no code then. With Tailscale the address stays.</p>}
          <p role="status"><WaitLine>{now.line?.asking ? `${now.line.asking} is getting its agent` : 'Waiting for the computer'}</WaitLine></p>
          <Feedback text={feedback.text} />
        </> : <>
          <p>{WARNING}</p>
          {line && <p role="status">{left > 0 ? 'That line does not work any more.' : 'The code expired.'}</p>}
          {!page.reach ? <p>Your other computers cannot reach this hub yet.</p> : !can ? <p>Update the app to do this here, or open Vocorum in a browser.</p> : <>
            {page.again.length > 0 && (
              <label className="field"><span className="field-label">Which computer</span>
                <select value={again} onChange={(e) => setAgain(e.target.value)}>
                  <option value="">A new one</option>
                  {page.again.map((name) => <option key={name} value={name}>{name} again, with its old channels</option>)}
                </select>
              </label>
            )}
            {now.line && !line && <p className="add-computer-note">A line made on {now.line.made_on} is open until {clock(now.line.expires_at)}. A new one ends it.</p>}
          </>}
          <Feedback text={feedback.text} />
          {now.added.length > 0 && (
            <ul className="access-list" aria-label="Added computers">
              {now.added.map((c) => (
                <li key={c.name}>
                  <span><b>{c.name}</b><small>{[c.system, `added ${dateTime(c.at)}`].filter(Boolean).join(', ')}</small></span>
                  <button type="button" className="button small" onClick={() => setRemoving(c.name)}>Remove</button>
                </li>
              ))}
            </ul>
          )}
        </>}
      {removing && <Remove name={removing} onClose={() => setRemoving(null)} />}
    </Dialog>
  )
}

/** Above his own card (friends/FullAccess.tsx has the same place, and goes first). */
export function NewComputerLine() {
  const on = useAddsComputers()
  const { line, added } = useStore((d) => d.state?.computers) ?? NONE
  const access = useStore((d) => (d.state?.full_access?.length ?? 0) > 0)
  const news = added.find((c) => c.news)
  const open = news ? null : line
  const there = on && !access && (news !== undefined || open !== null)
  const [shown, setShown] = useState<AddedComputer | null>(null)
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!there) return
    document.documentElement.dataset['access'] = 'on'
    return () => { document.documentElement.dataset['access'] = 'off' }
  }, [there])
  const takeBack = () => {
    setBusy(true)
    setFailed(false)
    void api.endComputerLine().catch(() => setFailed(true)).finally(() => setBusy(false))
  }
  return <>
    <div role="status" className={there ? 'access-line' : undefined}>
      {there && news && <>
        <button type="button" className="access-line-who" title="New computer" onClick={() => setShown(news)}><Icon name="monitor" size={20} /><span><b>{news.name}</b> was added to your computers</span></button>
        <button type="button" className="button small" onClick={() => setShown(news)}>Show</button>
      </>}
      {there && open && <>
        <span className="access-line-who" title="A computer can be added"><Icon name="monitor" size={20} /><span>A computer can be added until {clock(open.expires_at)}, from <b>{open.made_on}</b></span></span>
        <button type="button" className="button small" disabled={busy} onClick={takeBack}><Waits on={busy} failed={failed}>{failed ? 'Try again' : 'Cancel'}</Waits></button>
      </>}
    </div>
    {shown && <News computer={shown} onClose={() => setShown(null)} />}
  </>
}

function News({ computer, onClose }: { computer: AddedComputer; onClose: () => void }) {
  const { busy, failed, remove } = useRemoval()
  const keep = () => { void api.seenComputer(computer.name).catch(() => {}); onClose() }
  return (
    <Dialog title="New computer" className="access-sheet" onClose={onClose} footer={<>
      <button type="button" className="button danger" disabled={busy} onClick={() => remove(computer.name, onClose)}><Waits on={busy} failed={!!failed}>Remove</Waits></button>
      <button type="button" className="button primary" disabled={busy} onClick={keep}>Yes, that was me</button>
    </>}>
      <p><b>{computer.name}</b>{computer.system && ` (${computer.system})`} was added, {dateTime(computer.at)}. Its agents can run commands on your other computers.</p>
      <p>If this was not you, remove it now, and look through your devices in Settings.</p>
      <Feedback text={failed} />
    </Dialog>
  )
}
