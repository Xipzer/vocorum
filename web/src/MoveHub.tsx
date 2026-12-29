// "Move Vocorum to another computer" (SettingsBackup.tsx): saves into his folder now, and says what is left to do on the new one.
// There "Bring it back" (BringBack.tsx) has the hub here save once more and stop, where it can reach the folder.

import { useState } from 'react'
import { installLines } from '../../src/install-lines.ts'
import { CommandLine } from './CommandLine.tsx'
import { Dialog } from './Dialog.tsx'
import { PanelTabs } from './PanelTabs.tsx'
import { thisSystem } from './this-system.ts'
import { WaitLine } from './WaitRing.tsx'

/** `saved`: null while it does. `code`: its key, where he sees it already. */
export function MoveHub({ place, saved, wrong, code, again, onClose }: { place: string; saved: boolean | null; wrong?: string; code: string | null; again: () => void; onClose: () => void }) {
  const [system, setSystem] = useState<'windows' | 'unix'>(() => (thisSystem() === 'windows' ? 'windows' : 'unix'))
  return (
    <Dialog title="Move Vocorum" className="add-computer" onClose={onClose} footer={saved ? (leave: () => void) => <button type="button" className="button primary" onClick={leave}>Done</button>
      : saved === false && <button type="button" className="button primary" onClick={again}>Retry</button>}>
      <div className="add-computer-line">
        <p role="status">{saved === false ? wrong || 'The backup did not start.' : <WaitLine done={saved === true}>{saved ? `Saved in ${place}` : `Saving in ${place}`}</WaitLine>}</p>
        {saved && <>
          <PanelTabs radio label="Its system" tabs={[{ id: 'windows', label: 'Windows' }, { id: 'unix', label: 'Mac or Linux' }]} value={system} onChange={setSystem} />
          <p>Run this in {system === 'windows' ? 'PowerShell' : 'the terminal'} on the new computer.</p>
          <CommandLine text={installLines()[system]} />
          <p>Then press “Bring it back” there. It asks for {code ? 'this key:' : 'the key of your backup.'}</p>
          {code && <p className="settings-secret-value"><code>{code}</code></p>}
        </>}
      </div>
    </Dialog>
  )
}
