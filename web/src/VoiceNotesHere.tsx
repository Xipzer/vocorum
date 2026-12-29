// A voice note that no AI plan could listen to, and "Do it on this computer" under it (src/voice-notes.ts): pressed
// once, a bar while it is fetched, and the note is then done by itself. How it is afterwards, and its end, are in Setup
// and health.

import { useContext, useEffect, useRef, useState } from 'react'
import { api, type VoiceNotesHere } from './api.ts'
import { Button, type Interact } from './components.tsx'
import { useWhenBack, useWhenCut } from './hub-away.ts'
import { Icon } from './icons.tsx'
import { refused } from './known.ts'
import { lastRead } from './last-read.ts'
import { PressButton } from './PressButton.tsx'
import { LoginContext } from './login.tsx'
import type { Unheard } from './resume.ts'
import { Act, Behind, Feedback, Group, Item, Thing, ThingSign, useFeedback, usePageOpen } from './SettingsKit.tsx'
import { Confirm } from './Confirm.tsx'
import { refold } from './unfold.ts'
import { hubAway } from './writes.ts'

type Note = { channel: string; message: string }

// What this hub said last of them all, as this device heard it (as Talk's, TalkSetup.tsx). Of one note nothing is kept.
const heard = lastRead<VoiceNotesHere>('voice-notes')

/** What the hub says of it, read again while something is under way; null before its first answer, and where he may not. */
function useVoiceNotes(note?: Note, off = false, show: (said: VoiceNotesHere, set: () => void) => void = (_, set) => set()) {
  const [now, set] = useState<VoiceNotesHere | null>(() => (note ? null : heard.get()?.value ?? null))
  const setNow = (said: VoiceNotesHere) => { if (!about.current) heard.set(said); set(said) }
  const [lost, setLost] = useState(false)
  const [again, setAgain] = useState<number | null>(off ? null : 0)
  const open = useRef(true)
  const about = useRef(note)
  const shown = useRef(show)
  shown.current = show
  const moving = now?.state === 'loading' || (now?.state === 'on' && !!now.asked)
  useEffect(() => {
    open.current = true
    if (off) return
    const read = () => api.voiceNotes(about.current).then((said) => { if (open.current) shown.current(said, () => { setNow(said); setLost(false) }) }, (e) => { if (open.current) { setLost(true); if (refused(e)) setAgain(null) } })
    void read()
    const timer = moving ? setInterval(read, 2000) : undefined
    return () => { open.current = false; clearInterval(timer) }
  }, [moving, again, off])
  useWhenBack(lost && again !== null, () => setAgain((n) => (n ?? 0) + 1))
  useWhenCut(() => setAgain((n) => n === null ? n : n + 1))
  return {
    now,
    lost,
    refused: again === null,
    async choose(on: boolean) {
      // Not known whether it was made: the hub says which it is.
      const said = await api.setVoiceNotes(on, about.current).catch((e) => { if (hubAway(e) && open.current) setAgain((n) => (n ?? 0) + 1); throw e })
      if (open.current) shown.current(said, () => setNow(said))
    },
  }
}

const getting = ({ percent = 0 }: VoiceNotesHere) => `Getting it ready, ${percent}%.`
const Bar = ({ percent = 0 }: { percent?: number }) => <span className="connect-progress" role="progressbar" aria-label="Voice notes" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><i style={{ width: `${percent}%` }} /></span>

const curing = (now: VoiceNotesHere | null) => !!now?.asked && (now.state === 'loading' || now.state === 'on')
const canHere = (now: VoiceNotesHere | null) => !!now && now.off === null && now.state !== 'on'

/** `onCuring`: while it is being done, nothing about its message is red or waits for him. */
export function VoiceNoteRow({ note, said, retry, offer, why, comes, interact, onCuring }: { note: Note; said: string; interact: Interact; onCuring: (on: boolean) => void } & Unheard) {
  const login = useContext(LoginContext)
  const row = useRef<HTMLDivElement>(null)
  const { now, choose, refused: never } = useVoiceNotes(note, !offer, (next, set) => {
    const change = () => { set(); onCuring(curing(next)) }
    // Another height goes there in one move.
    if (row.current && (curing(next) !== curing(now) || (canHere(next) !== (now ? canHere(now) : !!login)))) refold(row.current, change)
    else change()
  })
  const feedback = useFeedback({ latestOnly: true, target: note.message })
  const on = now?.state === 'on'
  const here = now && canHere(now) ? now : null
  const doing = now && curing(now) ? now : null
  // Its place, until the hub has said whether it can.
  const asking = !!login && offer && !now && !never
  const failed = here?.state === 'failed' && here.asked
  const signIn = !!login && !on && why === null
  const line = why ?? (failed ? here.why : on ? null : !login ? 'The owner can sign in to an AI plan that can listen.' : here || asking ? 'Sign in to a plan that listens. Or use this computer: then recordings stay here.' : 'Sign in to an AI plan that can listen, then try again.')
  return (
    <div ref={row} className="resume-row voice-note-row">
      {doing ? (
        <div className="voice-note-curing" role="status">
          <Icon name="mic" size={16} />
          <span>Writing this one out as soon as it is ready<Bar percent={on ? 100 : doing.percent} /></span>
        </div>
      ) : comes ? (
        <>
          <div className="voice-note-curing" role="status"><Icon name="mic" size={16} /><span>{why}</span></div>
          <div className="resume-actions"><div className="resume-buttons"><Button c={{ ...retry, style: 2 }} interact={interact} disabled={false} first={false} /></div></div>
        </>
      ) : (
        <>
          <div className="resume-error">
            <Icon name="error" size={16} />
            <span title={said}>This voice note couldn't be turned into text.</span>
          </div>
          {line && <span className="resume-why resume-act">{line}</span>}
          <div className="resume-actions"><div className="resume-buttons">
            {asking && <span className="button voice-note-asking" aria-hidden="true">Do it on this computer (0.8 GB)</span>}
            {here && <PressButton className="button success" onPress={() => feedback.run(() => choose(true))}>{failed ? 'Try again' : `Do it on this computer${here.download_gb ? ` (${here.download_gb.toFixed(1)} GB)` : ''}`}</PressButton>}
            {signIn && <button type="button" className={`button${here || asking ? '' : ' success'}`} onClick={login}>Sign in to your AI plan</button>}
            <Button c={{ ...retry, style: here || signIn ? 2 : 3 }} interact={interact} disabled={false} first={!here && !signIn} />
          </div></div>
          <Feedback text={feedback.text} />
        </>
      )}
    </div>
  )
}

const LeaveOff = ({ going, ...end }: { going: boolean; onConfirm: () => unknown; onClose: () => void }) =>
  <Confirm title={going ? 'Stop setting up voice notes?' : 'Remove voice notes?'} line="They then need an AI plan that can listen." action={going ? 'Stop' : 'Remove'} icon={going ? 'stop' : 'trash'} danger {...end} />

/** Setup and health: only where it was chosen. */
export function VoiceNotesGroup() {
  const { now, lost, choose } = useVoiceNotes()
  const [asked, setAsked] = useState(false)
  const feedback = useFeedback({ latestOnly: true, target: 'voice-notes' })
  if (!now || now.state === 'none') return null
  const going = now.state === 'loading'
  const line = lost ? "The hub doesn't answer." : going ? getting(now) : now.state === 'failed' ? `Not working: ${now.why}` : "Where no AI plan listens, the hub's computer writes them out. Those recordings stay there."
  return (
    <Group title="Voice notes" note={line} action={<button type="button" className="button" onClick={() => setAsked(true)}>{going ? 'Cancel' : 'Remove'}</button>}>
      {going && <Bar percent={now.percent} />}
      {asked && <LeaveOff going={going} onConfirm={() => feedback.run(() => choose(false))} onClose={() => setAsked(false)} />}
      <Feedback text={feedback.text} />
    </Group>
  )
}

/** The same on a page with no room for it: one quiet row, and the rest on the page behind. */
export function VoiceNotesRow() {
  const { now, choose } = useVoiceNotes()
  const [open, setOpen] = usePageOpen('voice-notes')
  const [asked, setAsked] = useState(false)
  const feedback = useFeedback({ latestOnly: true, target: 'voice-notes' })
  if (!now || now.state === 'none') return null
  const going = now.state === 'loading'
  return (
    <>
      <Item lead={<Icon name="mic" size={26} />} label="Voice notes" value={going ? `${now.percent ?? 0}%` : now.state === 'failed' ? 'Not working' : 'On'} opens={() => setOpen(true)} />
      {open && (
        <Behind title="Voice notes" onBack={() => setOpen(false)}>
          <Thing picture={<ThingSign name="mic" />} name="Voice notes">{going ? getting(now) : now.state === 'failed' ? now.why : 'Written out on the hub’s computer'}</Thing>
          <Group><Act last icon="trash" onPress={() => setAsked(true)}>{going ? 'Stop' : 'Remove'}</Act></Group>
          {asked && <LeaveOff going={going} onConfirm={() => feedback.run(() => choose(false))} onClose={() => setAsked(false)} />}
          <Feedback text={feedback.text} />
        </Behind>
      )}
    </>
  )
}
