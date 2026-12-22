// What the app gives of the docked chats (apps/desktop/src-tauri/src/dock/desk.rs and own.rs; dock-protocol 6f).

export type Kind = 'mac' | 'windows' | 'linux' | 'iphone' | 'ipad' | 'android' | 'unknown'
export type Device = { id: string; me: boolean; mine: boolean; name: string | null; kind: Kind | null; missing: number; since: number | null; approvedBy: string | null }
export type Codes = { step: 'begins' | 'compare' | 'waits' | 'matched'; emoji?: number[]; decimals?: number[] }
export type Fault = { code: 'newer-version' | 'stopped' | 'removed-device' | 'unreadable' | 'out-of-step'; by: string | null; repair: boolean }
export type Dock = {
  id: string; own: boolean; state: string; compare: Codes | null; compared: boolean; devices: Device[]; undelivered: string[]
  stopped: boolean; behind: boolean; changing: boolean; fault: Fault | null; removed: string | null; copied: { from: string; at: number } | null
  label: string | null; last: { text: string; at: number; mine: boolean } | null; unread: number; draft: string | null; hidden: number
  /** This device begins the code: its person made the link. */
  starts?: boolean
}
export type Job = { action: 'add' | 'remove' | 'repair'; devices: string[]; left: string[]; waits: boolean; why: { code: string } | null }
/** `dockId` is the device's id in the chats: proven where the code was compared here, else only what it says of itself. */
export type OwnDevice = { device: string; name: string; kind: string; signedIn: number; in: boolean; me: boolean; dockId: string | null }
export type Warning = { why: string; runs: number; dead: boolean }
export type List = {
  me: string; own: { compare: (Codes & { device: string; starts: boolean }) | null; job: Job | null; large: Array<{ dock: string; device: string; bytes: number }>; devices: OwnDevice[]; absent: Array<{ device: string; docks: string[] }> }
  docks: Dock[]; warnings: Record<string, Warning> | null; sameId: boolean; copied: boolean; idle: number | null; invites: Array<{ dock: string; created: number; expires: number }>
}
export type Message = { id: string; device: string; mine: boolean; text: string; at: number; copiedFrom: string | null }
export type Line = { line: 'docked' | 'added' | 'removed' | 'repaired' | 'undocked'; at: number; device: string | null; name: string | null; mine: boolean; by: string | null }
export type Said = { messages: Message[]; lines: Line[]; more: boolean }
export type Invite = { dock: string; link: string; expires: number }
