import { Avatar, machinePicture } from './Avatar.tsx'
import { machineBotId } from './scope.ts'
import { useMachineName, useStore } from './store.ts'
import { explain } from './Tooltip.tsx'
import { fits } from './window-fits.ts'
import { E } from './emoji.tsx'
import { firstSign } from '../../src/signs.ts'

/** A machine by its picture; its name on hover, and on a tap where nothing hovers. `named`: its name stands beside it. */
export function MachineFace({ machine, taps, named }: { machine: string; taps?: boolean; named?: boolean }) {
  const state = useStore((d) => d.state)
  const name = useMachineName()(machine)
  const bot = state && machineBotId(state, machine), picture = machinePicture(state, machine)
  return (
    <span className="db-face" {...(named ? { 'aria-hidden': true } : { role: 'img', 'aria-label': name, title: name, 'data-tip-wide': '' })} onClick={taps ? (e) => { if (fits('(hover: none)')) explain(e.currentTarget) } : undefined}>
      {bot || picture ? <Avatar id={bot ?? `machine:${machine}`} name={name} size="inline" src={picture} /> : <span className="avatar inline" aria-hidden="true"><E>{firstSign(name)}</E></span>}
    </span>
  )
}
