// A shell that stays open while he is elsewhere in the app: its mark, how long it has left, and the way back to it (TerminalPage.tsx).

import { useEffect, useState } from 'react'
import { Icon } from './icons.tsx'
import { UnderHeader } from './panes.tsx'
import { every } from './seconds.ts'
import { useMachineName, useStore } from './store.ts'
import { endShell, findShells, pickShell, shellLeft, TERMINAL_FEATURE, TERMINAL_ROUTE, useShells, type Shell } from './terminal-live.ts'
import { PHONE, useMediaQuery } from './viewport.ts'

export function Left({ shell }: { shell: Shell }) {
  const [, turn] = useState(0)
  useEffect(() => every(10_000, () => turn((n) => n + 1)), [])
  return <span className="tm-left num">{shell.away ? 'Reconnecting' : shellLeft(shell)}</span>
}

/** Shells left when the app closed or reloaded are picked up again, once it knows the hub offers them. */
export function useLeftShells() {
  const offered = useStore((d) => d.state?.features?.includes(TERMINAL_FEATURE) === true)
  useEffect(() => { if (offered) findShells() }, [offered])
}

/** Anywhere else in the app: which shells are open, the way back, and End. In the channel list, and on a phone under
 *  the header of the page he is on (as a call is). */
export function ShellMark({ place, current, onOpen }: { place: 'list' | 'page'; current: string | null; onOpen: (id: string) => void }) {
  const phone = useMediaQuery(PHONE)
  const machineName = useMachineName()
  const live = useShells().filter((s) => !s.ended)
  const last = live.at(-1)
  if (!last || (place === 'page' && !phone) || (current === TERMINAL_ROUTE && (place === 'page' || !phone))) return null
  const words = live.length === 1 ? `Live shell on ${machineName(last.machine)}` : `${live.length} live shells`
  const mark = (
    <div className={`shell-mark${place === 'page' ? ' on-page' : ''}`} role="group" aria-label="Terminal" data-swipe="off">
      <button type="button" className="shell-mark-where" title={words} onClick={() => { pickShell(last.machine); onOpen(TERMINAL_ROUTE) }}>
        <Icon name="terminal" size={18} /><span><b>{words}</b><Left shell={last} /></span>
      </button>
      <button type="button" className="button tm-end" aria-label={live.length === 1 ? `End the shell on ${machineName(last.machine)}` : 'End all shells'} onClick={() => { for (const s of live) endShell(s.machine) }}>{live.length === 1 ? 'End' : 'End all'}</button>
    </div>
  )
  return place === 'page' ? <UnderHeader>{mark}</UnderHeader> : mark
}
