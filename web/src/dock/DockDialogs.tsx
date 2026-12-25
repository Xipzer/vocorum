// What stands over the docked chats: a link to invite, a link that was sent, who can read, and the questions before
// something that cannot be taken back. One host in the app shell.

import { useEffect, useId, useState } from 'react'
import { useCopyMark } from '../clipboard.tsx'
import { Confirm } from '../Confirm.tsx'
import { Dialog } from '../Dialog.tsx'
import { FormError } from '../ErrorNote.tsx'
import { PasteField } from '../PasteField.tsx'
import { PressButton } from '../PressButton.tsx'
import { Waits } from '../WaitRing.tsx'
import { Icon, type IconName } from '../icons.tsx'
import { untilTime } from '../text.ts'
import { DeviceRow, whoReads } from './DockParts.tsx'
import { act, deviceName, linkHub, openAsk, personOf, pick, rename, run, said, show, startAnew, theirs, useDock, useDocked, watch } from './dock.ts'
import type { Dock, Invite } from './shapes.ts'
import { openOutside } from '../outside.ts'

const close = () => openAsk(null)

export function DockDialogs({ onOpen }: { onOpen: (route: string) => void }) {
  const { ask, list, open } = useDock((d) => d)
  const dock = ask && 'dock' in ask ? list?.docks.find((d) => d.id === ask.dock) : undefined
  const there = useDocked()
  useEffect(() => { if (there) void watch() }, [there])
  if (!there) return null
  if (!ask) return <DigitsDialog />
  if (ask.kind === 'anew') return (
    <Confirm title="Start again on this device?" action="Start again" danger onCancel={close} onConfirm={() => { close(); void startAnew() }}>
      <p>The docked chats on this device are deleted. It joins them again as a new device.</p>
    </Confirm>
  )
  if (!open) return null
  if (ask.kind === 'link') return <OpenLink url={ask.url} />
  if (ask.kind === 'invite') return <><InviteDialog onOpen={onOpen} /><DigitsDialog /></>
  if (ask.kind === 'accept') return <><AcceptDialog onOpen={onOpen} /><DigitsDialog /></>
  if (!dock) return null
  if (ask.kind === 'people') return <PeopleDialog dock={dock} />
  if (ask.kind === 'repair') return <RepairDialog dock={dock} />
  if (ask.kind === 'forget') return (
    <Confirm title="Delete this chat?" action="Delete" danger onCancel={close} onConfirm={() => { close(); void run('forget', { dock: dock.id }, () => pick(null)) }}>
      <p>It is deleted on this device only.</p>
    </Confirm>
  )
  return dock.compared ? (
    <Confirm title={`Undock from ${personOf(dock)}?`} action="Undock" danger onCancel={close} onConfirm={() => { close(); void run('undock', { dock: dock.id }) }}>
      <p>Nobody can write here after that. What was written stays on your devices and on theirs.</p>
    </Confirm>
  ) : (
    <Confirm title="End this link?" action="End link" danger onCancel={close} onConfirm={() => { close(); void run('undock', { dock: dock.id }, () => pick(null)) }}>
      <p>You can make a new one at any time.</p>
    </Confirm>
  )
}

/** A computer that cannot confirm by itself: two digits to type on a device that can. */
const ACTS: Record<string, string> = { key: 'Confirm the set-up', unlock: 'Confirm to unlock', invite: 'Confirm the link', accept: 'Confirm the dock', add: 'Confirm the new device', remove: 'Confirm the removal', repair: 'Confirm making it anew' }

function DigitsDialog() {
  const digits = useDock((d) => d.digits)
  const [, turn] = useState(0)
  useEffect(() => {
    if (!digits) return
    const timer = window.setInterval(() => turn((n) => n + 1), 1000)
    return () => window.clearInterval(timer)
  }, [digits])
  if (!digits) return null
  const left = Math.max(0, Math.ceil((digits.until - Date.now()) / 1000))
  const stop = () => void act('stop').catch(() => {})
  return (
    <Dialog title={ACTS[digits.act ?? ''] ?? 'Confirm on another device'} className="dock-dialog dock-digits" onClose={stop} footer={<button className="button" onClick={stop}>Cancel</button>}>
      <p>Open Vocorum on your phone or Mac and type this number.</p>
      <output className="num">{digits.digits}</output>
      <span className="num">{`${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`}</span>
    </Dialog>
  )
}

function Fact({ icon, children }: { icon: IconName; children: React.ReactNode }) {
  return <li><Icon name={icon} size={18} /><span>{children}</span></li>
}
/** What both people have to know before anything private is written (dock-protocol 5 and 6e). */
const Facts = () => (
  <ul className="dock-facts">
    <Fact icon="shield">Only your devices and theirs can read what you write.</Fact>
    <Fact icon="monitor">On Windows and Linux, and on a computer that runs a hub, programs running as you or them can read it too. Agents are such programs.</Fact>
    <Fact icon="server">Your two hubs connect directly: each of you can see the other’s internet address.</Fact>
    <Fact icon="key">You both trust whoever signs the Vocorum app you use.</Fact>
  </ul>
)

function InviteDialog({ onOpen }: { onOpen: (route: string) => void }) {
  const [made, setMade] = useState<Invite | null>(null)
  const { busy, error, list } = useDock((d) => d)
  const { copied, copy } = useCopyMark()
  const joined = made && list?.docks.some((d) => d.id === made.dock)
  // They opened it: on to the code.
  useEffect(() => { if (joined) { close(); show(made.dock, onOpen) } }, [joined, made])
  if (!made) return (
    <Dialog title="Invite someone" className="dock-dialog" onClose={close} footer={(leave) => <>
      <button className="button" onClick={leave}>Cancel</button>
      <PressButton className="button success" busy={busy} onPress={() => run<Invite>('invite', {}, setMade)}>Make a link</PressButton>
    </>}>
      <Facts />
      <FormError>{error}</FormError>
    </Dialog>
  )
  return (
    <Dialog title="Send them this link" className="dock-dialog" onClose={close} footer={(leave) => <>
      <PressButton className="button danger" busy={busy} onPress={() => run('endInvite', { dock: made.dock }, close)}>End link</PressButton>
      <button className="button" onClick={leave}>Done</button>
    </>}>
      <button type="button" className="dock-link-field" onClick={() => void copy(made.link)} aria-label="Copy the link"><code>{made.link}</code><Icon name={copied ? 'check' : 'copy'} size={18} /></button>
      <p>{`It works once, until ${untilTime(made.expires)}. When they have opened it, you compare a code.`}</p>
      <FormError>{error}</FormError>
    </Dialog>
  )
}

function AcceptDialog({ onOpen }: { onOpen: (route: string) => void }) {
  const id = useId()
  const [link, setLink] = useState('')
  const { busy, error } = useDock((d) => d)
  const hub = linkHub(link)
  const wrong = link.trim() !== '' && !hub
  return (
    <Dialog title={hub ? `Dock with ${hub}?` : 'Open a link'} className="dock-dialog" onClose={close}
      onSubmit={() => { if (hub && !busy) void run<{ dock: string }>('accept', { link: link.trim() }, (r) => { close(); show(r.dock, onOpen) }) }}
      footer={(leave) => <>
        <button type="button" className="button" onClick={leave}>Cancel</button>
        <button className="button success" disabled={!hub} aria-disabled={busy || undefined}><Waits on={busy} failed={!!error}>Dock</Waits></button>
      </>}>
      <div className="field"><label className="field-label" htmlFor={id}>The link you were sent</label>
        <PasteField id={id} value={link} autoFocus autoComplete="off" spellCheck={false} placeholder="vocorum-dock://" onChange={(e) => setLink(e.target.value)} />
        {wrong && <span className="field-description" role="alert">{said({ code: 'hub-400' })}</span>}
      </div>
      {hub && <Facts />}
      <FormError>{error}</FormError>
    </Dialog>
  )
}

function PeopleDialog({ dock }: { dock: Dock }) {
  const [name, setName] = useState(dock.label ?? '')
  const other = theirs(dock), mine = dock.devices.filter((d) => d.mine)
  const save = () => { if (name.trim() !== (dock.label ?? '')) rename(dock.id, name.trim()) }
  return (
    <Dialog title={personOf(dock)} className="dock-dialog" onClose={close} onSubmit={(leave) => { save(); leave() }} footer={<button className="button success">Done</button>}>
      <label className="field"><span className="field-label">Their name, for you</span><input value={name} maxLength={80} autoComplete="off" onChange={(e) => setName(e.target.value)} /></label>
      <h3>Their devices</h3>
      <ul>{other.map((d) => <DeviceRow key={d.id} device={d} dock={dock} />)}</ul>
      <h3>Yours</h3>
      <ul>{mine.map((d) => <DeviceRow key={d.id} device={d} dock={dock} />)}</ul>
      {whoReads('you or them', dock.devices) && <p>{whoReads('you or them', dock.devices)}</p>}
    </Dialog>
  )
}

function RepairDialog({ dock }: { dock: Dock }) {
  const mine = dock.devices.filter((d) => d.mine && !d.me)
  const [without, setWithout] = useState<string[]>(() => mine.filter((d) => d.id === dock.fault?.by).map((d) => d.id))
  const toggle = (id: string) => setWithout((w) => w.includes(id) ? w.filter((x) => x !== id) : [...w, id])
  return (
    <Confirm title="Make this chat anew?" action="Make anew" onCancel={close} onConfirm={() => { close(); void run('repair', { dock: dock.id, without }) }}>
      <p>What was written stays. No new code is needed.</p>
      {mine.length > 0 && <ul className="dock-without">{mine.map((d) => (
        <li key={d.id}><label><input type="checkbox" checked={!without.includes(d.id)} onChange={() => toggle(d.id)} />{`Keep ${deviceName(d)} in it`}</label></li>
      ))}</ul>}
    </Confirm>
  )
}

function OpenLink({ url }: { url: string }) {
  // The site's name in plain letters: a look-alike in foreign ones shows as xn--.
  const { hostname, href } = new URL(url)
  return (
    <Confirm title={`Open ${hostname}?`} action="Open" onCancel={close} onConfirm={() => { close(); openOutside(href) }}>
      <p className="dock-url">{url}</p>
      <p>The site will see that you visited it.</p>
    </Confirm>
  )
}
