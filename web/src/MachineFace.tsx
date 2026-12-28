import { Avatar } from './Avatar.tsx'
import { machineBotId } from './scope.ts'
import { useMachineName, useStore } from './store.ts'
import { explain } from './Tooltip.tsx'
import { fits } from './window-fits.ts'

/** A machine by its picture; its name on hover, and on a tap where nothing hovers. `named`: its name stands beside it. */
export function MachineFace({ machine, taps, named }: { machine: string; taps?: boolean; named?: boolean }) {
  const state = useStore((d) => d.state)
  const name = useMachineName()(machine)
  return (
    <span className="db-face" {...(named ? { 'aria-hidden': true } : { role: 'img', 'aria-label': name, title: name, 'data-tip-wide': '' })} onClick={taps ? (e) => { if (fits('(hover: none)')) explain(e.currentTarget) } : undefined}>
      <Avatar id={(state && machineBotId(state, machine)) ?? machine} name={name} size="inline" machine={machine} />
    </span>
  )
}
