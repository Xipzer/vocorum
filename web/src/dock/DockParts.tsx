// The parts the docked chats' screens share: the codes, who can read, a device's row.

import { Icon, type IconName } from '../icons.tsx'
import { dateTime } from '../text.ts'
import { deviceName, KINDS, nameOf, readsAlong, SAS } from './dock.ts'
import type { Codes, Device, Dock } from './shapes.ts'
import { inSentence } from '../direction.ts'

const FACES: Record<string, IconName> = { iphone: 'handset', android: 'handset', ipad: 'tablet' }

/** The seven emoji with their names, and the numbers for reading aloud. */
export function CodeGrid({ codes }: { codes: Codes }) {
  return <>
    <ol className="dock-code" aria-label="The code on this device">
      {codes.emoji?.map((n, i) => <li key={i}><span className="dock-glyph" aria-hidden="true">{SAS[n]?.[0]}</span><b>{SAS[n]?.[1]}</b></li>)}
    </ol>
    {codes.decimals && <p className="dock-numbers num">{codes.decimals.join('  ')}</p>}
  </>
}

export function DeviceRow({ device, dock, first, children }: { device: Device; dock?: Dock; first?: string | false; children?: React.ReactNode }) {
  const kind = KINDS[device.kind ?? 'unknown']
  const facts = [kind, device.me && 'this device', device.since && `since ${dateTime(device.since)}`, dock && nameOf(dock, device.approvedBy) && `approved on ${inSentence(nameOf(dock, device.approvedBy))}`, first]
  return (
    <li className="dock-device">
      <Icon name={FACES[device.kind ?? ''] ?? 'monitor'} size={20} />
      <span><b dir="auto">{deviceName(device)}</b><span>{facts.filter(Boolean).join(' · ')}</span></span>
      {children}
    </li>
  )
}

/** One sentence each, only where it holds (dock-protocol 6e): who reads along on these devices. */
export function whoReads(whose: string, devices: Device[]) {
  if (!devices.some(readsAlong)) return null
  return `On Windows and Linux, programs running as ${whose}, agents included, can read this chat while open.`
}
