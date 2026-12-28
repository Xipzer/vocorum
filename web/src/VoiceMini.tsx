import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { Icon } from './icons.tsx'
import { store, useAccessScope, useStore } from './store.ts'

// The dock controls the original recording. Only play, pause or dismissal
// changes it; the inline waveform alone follows the audio clock.
type Note = { owner: number; audio: HTMLAudioElement; channelId: string; messageId: string; sender: string; paused: boolean; account: () => boolean }
let active: Note | null = null
let nextOwner = 0
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function publish(note: Note | null) {
  active = note
  for (const listener of listeners) listener()
}

export function playingNote(audio: HTMLAudioElement, channelId: string, messageId: string, sender: string) {
  if (audio.paused || !audio.isConnected) return
  if (store.data.pendingAccess) { audio.pause(); return }
  if (active && active.audio !== audio) active.audio.pause()
  if (file !== audio) file?.pause()
  // A press on the previous player must not finish on its successor. Pause and
  // resume of this same player retain the controls and their keyboard focus.
  const owner = active?.audio === audio ? active.owner : ++nextOwner
  publish({ owner, audio, channelId, messageId, sender, paused: false, account: store.viewerGuard() })
}

// One sound at a time: a sound file or a film has its own player where it stands and no place in the dock.
let file: HTMLMediaElement | null = null
export function playingFile(audio: HTMLMediaElement) {
  if (active) active.audio.pause()
  if (file !== audio) file?.pause()
  file = audio
  for (const end of ['pause', 'emptied']) audio.addEventListener(end, () => { if (file === audio) file = null }, { once: true })
}

export function pausedNote(audio: HTMLAudioElement) {
  if (active?.audio === audio && audio.paused) publish({ ...active, paused: true })
}

/** The hub's message took the place of the row it plays in. */
export function noteIsIn(audio: HTMLAudioElement, messageId: string) {
  if (active?.audio === audio && active.messageId !== messageId) publish({ ...active, messageId })
}

export function closeNote(audio: HTMLAudioElement) {
  if (active?.audio !== audio) return
  publish(null)
  audio.pause()
}

export function VoiceMini({ channelId, title, jump }: { channelId: string; title: string; jump: (id: string) => void }) {
  const note = useSyncExternalStore(subscribe, () => active?.channelId === channelId ? active : null, () => null)
  // The note plays on through an access check; another account or a settled loss of this chat ends it.
  const listed = useStore(() => !!store.channel(channelId))
  const scope = useAccessScope(() => listed)
  const shown = useRef(scope)
  useLayoutEffect(() => {
    if (note && (!note.account() || (shown.current !== null && scope === null))) closeNote(note.audio)
    shown.current = scope
  }, [note, scope])
  if (!note || !note.account() || scope === null) return null
  const { audio, sender, paused, messageId } = note
  const toggle = () => {
    if (!audio.paused) audio.pause()
    else void audio.play().catch(() => { if (audio.error) closeNote(audio) })
  }
  return (
    <div key={note.owner} className="voice-mini" role="group" aria-label="Voice note playback">
      <button type="button" className="voice-mini-toggle" onClick={toggle} aria-label={paused ? 'Resume playback' : 'Pause playback'}>
        <Icon name={paused ? 'play' : 'pause'} size={16} />
      </button>
      <button type="button" className="voice-mini-source" aria-label="Show voice note" title={`${sender} · ${title}`} onClick={() => jump(messageId)}>
        <strong dir="auto">{sender}</strong>
        <span dir="auto">{title}</span>
      </button>
      <button type="button" className="voice-mini-close" onClick={() => closeNote(audio)} aria-label="Close player"><Icon name="close" size={18} /></button>
    </div>
  )
}
