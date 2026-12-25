// Built-in client extensions an edition compiles into the app. Each may add a
// page (#/x/<id>), an entry on the rail, a row in the sidebar, a note per row of
// Agents, and a section and a count to the Inbox. Hub events reach them through store.onEvent. Public Vocorum ships none.

import type { ReactNode } from 'react'
import type { Surfaces } from '../../src/usage/allow.ts'
import type { Channel, HubState, SessionSummary } from './api.ts'
import type { IconName } from './icons.tsx'

// An entry on the server rail, above the servers. `image` is a round face
// (a data URL); `presence` a dot on it; `count` a red badge, hidden while `working`; `status`
// follows the label in its tooltip and accessible name.
export type RailEntry = { label: string; image: string; presence?: 'down' | 'call' | null; count?: number; working?: boolean; status?: string }

// Names for a thread, from an assistant the edition runs. `suggestName` reads the thread and
// answers with a short name, or with `name: null` and a `note` saying why not ("model offline");
// the Rename dialog waits about 50 s for it and aborts `signal` when it closes or gives up.
// `applyName`, when given, renames in place of the hub's own rename. `name` is who suggests,
// shown as "<name> is thinking…". Only the hub owner sees any of it.
export type RenameSuggester = {
  name: string
  suggestName: (threadId: string, signal: AbortSignal) => Promise<{ name: string | null; note?: string }>
  applyName?: (threadId: string, name: string) => Promise<void>
}

// On phones, while in the room's call and looking at another screen: a round face that floats over
// the page in place of the call pill. `image` is the face (any image URL), `label` names the call
// ("<label> call"), and `level`, read once a frame, is how loud the room is now (0 to 1), drawn as
// a ring round the face.
// `around`, in place of the ring: the room's own picture of its call (its visualizer), drawn in a
// square one and a half times the face's width, centred on it; it never takes a touch.
// A button fanned out beside the call bubble. `hold`: pressed and held, down and up are called (a
// hold to talk); a short press is still a click.
export type CallBubbleAction = { label: string; icon: IconName; run: () => void; tone?: 'off' | 'leave'; disabled?: boolean; hold?: { down: () => void; up: () => void } }
// `actions`: in place of mute, deafen and hang up. `openLabel`: what a second tap opens.
export type CallBubbleSpec = { image: string; onImageError?: () => void; label: string; level?: () => number; around?: ReactNode; actions?: CallBubbleAction[]; openLabel?: string }

export type ClientExtension = {
  id: string
  title?: string
  ownerOnly?: boolean
  // A hook: a voice room this extension knows as its own gets its stage in place of the tiles and,
  // if it has one, its chat in the room's chat pane, and with `bubble` its call floats on phones
  // as a face rather than the pill; null for any other room. `box`: the message box (Composer's
  // channelId) his held words go to when he leaves instead of going on; without it the room's own.
  useVoiceRoom?: (props: { channel: Channel; state: HubState; here: boolean }) => { stage: ReactNode; chat?: ReactNode; bubble?: CallBubbleSpec; box?: string } | null
  Page?: (props: { onMenu: () => void; onOpen: (id: string) => void }) => ReactNode
  // A hook: the agent the page belongs to (its machine's name), if any. Services then offers that
  // agent's own, as a machine's direct messages do.
  useAgent?: () => string | null
  SidebarRow?: (props: { active: boolean; onOpen: () => void }) => ReactNode
  BeforeChannels?: (props: { current: string | null; onOpen: (id: string) => void }) => ReactNode
  OverviewNote?: (props: { session: SessionSummary }) => ReactNode
  InboxSection?: (props: { onOpen: (id: string) => void }) => ReactNode
  // A hook: items in InboxSection, added to the bell's count.
  useInboxCount?: () => number
  // The hub owner's rail entry: clicking it opens #/x/<id>, and while it is picked `Column` takes
  // the channel list's place, as the direct messages do. `owns` keeps it picked for a channel
  // opened from that column. Nothing of it is drawn or called for anyone else.
  rail?: {
    useEntry: () => RailEntry | null
    Column?: (props: { current: string | null; onOpen: (id: string) => void }) => ReactNode
    owns?: (id: string) => boolean
  }
  // What of its own the owner's usage counts name (src/usage/allow.ts); its hub half gives the same `surfaces`.
  // `page`: the one its Page is. `pressed`: the one a press belongs to, counted as 'act'. `sent`: the one a
  // message sent from this box counts as, null to leave it out, undefined for a box that is not its own.
  counts?: { surfaces: Surfaces; page?: string; pressed?: (at: Element) => string | null; sent?: (box: Element) => string | null | undefined }
  // With it, Rename on a thread opens a dialog with a Suggest button; without, it renames in the header.
  renamer?: RenameSuggester
}

export const extensions: ClientExtension[] = []
