// Hold and Resume: his open sentence waits while he thinks (voice.ts setHold). One large button in the middle of a
// row of its own over the call's controls, in a thread's talk and in a voice room, in reach of a thumb. It comes
// and goes with the sentence and the row stays, so nothing else moves.

import { Icon } from './icons.tsx'
import { setHold, type VoiceUi } from './voice.ts'

/** `box`: whose message box his words go to when the hold ends without him going on; without it the call's own. */
export function HoldSentence({ open, box }: { open: VoiceUi['open']; box?: string }) {
  return (
    <div className="hold-sentence">
      {open && (
        <button className={open.held ? 'on' : undefined} onClick={() => setHold(!open.held, box)}>
          <Icon name={open.held ? 'play' : 'pause'} size={22} />
          {open.held ? 'Resume' : 'Hold'}
        </button>
      )}
    </div>
  )
}
