// A backup brought back on a new hub (src/bring-back.ts): the first of the first steps where one was found, one quiet row
// among the later ones where not. Then its key, once, and the hub that was takes the place of this one.

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { api, ApiError, type BackView } from './api.ts'
import { Dialog } from './Dialog.tsx'
import { FormError } from './ErrorNote.tsx'
import { PasteField } from './PasteField.tsx'
import { PressButton } from './PressButton.tsx'
import { Radios } from './SettingsKit.tsx'
import { store, useStore } from './store.ts'
import { dateTime, machineLabel } from './text.ts'
import { WaitLine } from './WaitRing.tsx'

const TITLE = 'Bring back a backup'
const night = (at: number | undefined) => (at ? dateTime(at) : 'From before')
const nights = ({ found }: BackView) => found.map((f) => ({ id: f.folder, label: f.name, note: night(f.at) }))

export type Bringing = { /** Set: one was found, and it is the first step. */ found: { title: string; line: string } | null; press: () => void; question: ReactNode }

/** Null: not a new hub, or not its own computer. */
export function useBringBack(): Bringing | null {
  const first = useStore((d) => d.state?.hub_owner === true && d.state.first_steps === true && d.state.first_days === true)
  const online = useStore((d) => d.online)
  const [now, setNow] = useState<BackView | null>(null)
  const [asking, setAsking] = useState(false)
  const hear = useCallback((request: () => Promise<BackView>) => {
    const viewer = store.viewerGuard()
    return request().then((said) => { if (viewer()) setNow(said); return said })
  }, [])
  const stage = now?.stage, soon = now?.looking === true || stage === 'saving'
  useEffect(() => { if (first && online) hear(() => api.bringBack()).catch(() => {}) }, [first, online, hear])
  useEffect(() => {
    if (!soon) return
    const timer = setInterval(() => void hear(() => api.bringBack()).catch(() => {}), 1000)
    return () => clearInterval(timer)
  }, [soon, hear])
  // The hub ends, and the one that was answers in its place: another account and other chats, so the page begins anew.
  const [moved, setMoved] = useState(false)
  useEffect(() => {
    if (stage !== 'starting') return
    let away = false
    const timer = setInterval(() => void api.bringBack().then((said) => {
      // One that was away is another one now, also where that is new itself.
      if (away || !(said.stage || said.failed)) location.reload()
      else if (said.stage !== 'starting') setNow(said)
    }, (error: unknown) => {
      // It answers again, and to nobody who has not signed in.
      if (away && error instanceof ApiError && [401, 403].includes(error.status)) return location.reload()
      away = true
      setMoved(true)
    }), 1500)
    return () => clearInterval(timer)
  }, [stage])
  if (!first || !now?.offered) return null
  const [one] = now.found
  return {
    found: one ? { title: `Backup found on ${one.name}`, line: night(one.at) } : null,
    press: () => { setAsking(true); if (!one) void hear(() => api.bringBack(true)).catch(() => {}) },
    question: asking && <BringBackSheet now={now} moved={moved} hear={hear} onClose={() => { setAsking(false); if (stage !== 'starting') void hear(api.dropBack).catch(() => {}) }} />,
  }
}

function BringBackSheet({ now, moved, hear, onClose }: { now: BackView; moved: boolean; hear: (request: () => Promise<BackView>) => Promise<BackView>; onClose: () => void }) {
  const [chosen, choose] = useState<string | null>(null), [typed, setTyped] = useState(''), [key, setKey] = useState('')
  const [first] = now.found, folder = chosen ?? first?.folder ?? typed.trim(), { stage } = now
  if (stage === 'starting') return (
    <Dialog title="Bringing it back" className="bring-back" onClose={onClose} footer={now.port && moved ? <a className="button success" href={`http://${location.hostname}:${now.port}/`}>Open Vocorum</a> : undefined}>
      {now.port && moved ? <p>In a moment it answers at another address.</p> : <WaitLine>Your chats come here in a moment</WaitLine>}
    </Dialog>
  )
  const beside = now.beside && machineLabel(now.beside)
  if (stage === 'saving') return (
    <Dialog title="Bringing it back" className="bring-back" onClose={onClose}><WaitLine>{beside} saves once more</WaitLine></Dialog>
  )
  if (stage === 'asks') return (
    <Dialog title="Bring it back?" className="bring-back" onClose={onClose} footer={(close) => <>
      <button className="button" onClick={close}>Cancel</button>
      <PressButton className="button success" onPress={() => hear(() => api.startBack())}>Bring it back</PressButton>
    </>}>
      <p>
        {now.saves ? `Your hub still runs on ${beside}. It saves once more and stops.`
          : now.saves === false ? `${beside} could not save once more. What came after ${now.at ? dateTime(now.at) : 'the backup'} is not in it.` : <>
            {now.at ? `It is from ${dateTime(now.at)}. What came after that is not in it.` : 'What came after it is not in it.'}
            {beside && ` Your hub still runs on ${beside}. It stops there.`}
          </>}
        {now.signIn && ' This browser signs in anew afterwards.'}
      </p>
    </Dialog>
  )
  const open = async () => {
    let said = await hear(() => api.openBack(folder, key))
    // Until it stands open, or says why not.
    while (said.stage === 'opening') {
      await new Promise((soon) => setTimeout(soon, 500))
      said = await hear(() => api.bringBack()).catch(() => said)
    }
    return !said.failed
  }
  return (
    <Dialog title={TITLE} className="bring-back" onClose={onClose} onSubmit={() => {}} footer={(close) => <>
      <button type="button" className="button" onClick={close}>Cancel</button>
      <PressButton type="submit" className="button success" disabled={!folder} onPress={open}>Open</PressButton>
    </>}>
      {now.found.length > 1 ? <Radios name="back" label="Which one" value={folder} onChange={choose} options={nights(now)} />
        : first ? <p dir="auto">{first.name} · {night(first.at)}</p>
        : <label className="field"><span className="field-label">Its folder on this computer</span><PasteField autoComplete="off" placeholder="Full path" value={typed} onChange={(e) => setTyped(e.target.value)} /></label>}
      <label className="field"><span className="field-label">Its key</span><PasteField autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} /></label>
      {!stage && now.failed && <FormError>{now.failed}</FormError>}
    </Dialog>
  )
}
