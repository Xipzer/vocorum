// What "Move from Discord" (connect.ts) has done, in the hub's folder.

import path from 'node:path'
import type { HubPaths } from '../config.ts'
import { stillRuns, type thisProcess } from '../folder-owner.ts'
import { readJson } from '../whole-file.ts'

export type Named = { id: string; name: string }
/** How the person's own Kimaki was started, for the way back. */
export type Was =
  /** `words`: how it ran, which its service may only say to a shell. */
  | { how: 'systemd'; name: string; file: string; words?: string[] | null }
  | { how: 'launchd'; name: string; file: string; words?: string[] | null }
  | { how: 'command'; command: string[] | null; cwd: string }
  | { how: 'off' }
/** back: their own is being started again. */
export type ConnectStage = 'look' | 'switch' | 'history' | 'ready' | 'back' | 'failed'
export type DiscordSide = {
  stage: ConnectStage
  at: string
  by?: ReturnType<typeof thisProcess>
  failed?: string
  dataDir: string
  bot: Named
  you: Named | null
  servers: Named[]
  /** What the person writes in Vocorum goes to Discord too. */
  copy: boolean
  /** When the hub's Kimaki took over on Discord: what the bot says from then on is drawn here by the agent itself. */
  since: number
  /** Set from the moment their Kimaki is stopped until it is theirs again. */
  was?: Was
}

export const sideFile = (paths: HubPaths) => path.join(paths.root, 'discord-side.json')
export const readSide = (paths: HubPaths) => readJson<DiscordSide | null>(sideFile(paths), null)
/** A move or its way back is being made now. */
export const going = (side: DiscordSide | null) => side?.by !== undefined && stillRuns(side.by)
/** The folder of the Discord Kimaki this hub runs. Null: none. */
export const discordPeer = (paths: HubPaths) => { const side = readSide(paths); return side?.was ? side.dataDir : null }
