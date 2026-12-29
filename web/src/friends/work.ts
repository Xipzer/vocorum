// A friend's agent that works on a computer here (docs/connect.md, "Work on the other computer"): what the hub says of it,
// and asking it.

import { call } from '../api.ts'

export type Level = 'off' | 'normal' | 'trusted'
/** `side`: `gives` where the room is, `asks` where the agent is. `ends`: a question, or an open room, at the latest. `taken`: its changes are gone from the room. */
export type FriendJob = { id: string; side: 'gives' | 'asks'; name: string; /** It reads a chat, and works in no folder. */ chat?: boolean; what: string; /** `draft`: of a question, his agent's answer lies before him, or it had none. */ state: 'asked' | 'open' | 'draft' | 'ended' | 'refused'; why: string | null; asked: number; opened: number | null; ended: number | null; ends: number | null; commands: number; taken: number | null; /** What was taken can be put back, for a week. */ back: boolean; /** Words are wanted, and nothing done: `what` is the question. `answer`: before it is sent, a draft for him alone. */ question?: boolean; answer?: string | null; /** It ran without him, on Trusted: a line in the chat and no card. */ line?: boolean; /** What was stopped of it, and why: that needs him, so it is a card. */ held?: string | null; /** How many it changed, also once they are taken. */ files?: number; /** `asks`: his own agent's thread that asked. */ thread?: string | null; /** Its message in the chat with the friend. */ message?: string | null }
/** `machine`: null is the hub's own computer. */
export type Folder = { id: string; name: string; folder: string; machine: string | null; /** Files the room would hide, that he lets their agents see. */ show: string[] }
/** `chat`: the thread whose words a room gets as they are then. Nothing is written back. */
export type SharedChat = { id: string; name: string; chat: string }
/** `answers`: an agent of his can look for an answer itself. */
export type Work = { level: Level; answers?: boolean; folders: Array<Folder | SharedChat>; jobs: FriendJob[] }
/** `care`: starts something by itself, or tells an agent what to do. `yours`: he changed it too while the job ran. `hidden`: his holds a key, so they never saw it, and it stays. */
export type Change = { file: string; how: 'new' | 'changed' | 'gone'; size: number; program: boolean; care: boolean; hidden: boolean; yours: boolean; added?: number; removed?: number }
export type RecordLine = { at: number; job: string; what: string }

type Now = { work: Work }
export type Left = { file: string; why: string }
const at = (friend: string, path: string) => `/client/friends/${friend}/work/${path}`
const post = <T>(friend: string, path: string, json: unknown = {}) => call<T>(at(friend, path), { method: 'POST', json, limit: 90_000 })
export const workApi = {
  level: (friend: string, level: Level) => post<Now>(friend, 'level', { level }),
  /** `hidden`: files in it that look like secrets by their name, `keys`: texts with one in them. Both are empty in the room but for `show`. */
  share: (friend: string, folder: { machine: string | null; folder: string; name: string; show?: string[] }) => post<Now & { hidden: string[]; keys: string[] }>(friend, 'folders', { ...folder, machine: folder.machine ?? '' }),
  shareChat: (friend: string, chat: string) => post<Now>(friend, 'folders', { chat }),
  /** 409 while their agent works or asks there, unless `ends`. */
  unshare: (friend: string, id: string, ends: boolean) => call<Now>(at(friend, `folders/${id}${ends ? '' : '?unless=work'}`), { method: 'DELETE' }),
  shareAgain: (friend: string, id: string) => post<Now>(friend, `folders/${id}/back`),
  answer: (friend: string, job: string, how: 'yes' | 'no' | 'stop' | 'leave' | 'back') => post<Now & { left?: Left[] }>(friend, `jobs/${job}/${how}`),
  reply: (friend: string, job: string, text: string) => post<Now>(friend, `jobs/${job}/answer`, { text }),
  changes: (friend: string, job: string) => call<{ changes: Change[] }>(at(friend, `jobs/${job}/changes`)).then((r) => r.changes),
  /** Null: there is none, or it is no text, too long, or hidden. */
  file: (friend: string, job: string, name: string) => call<{ before: string | null; after: string | null }>(at(friend, `jobs/${job}/changes/file?name=${encodeURIComponent(name)}`)),
  /** `all`: nothing else of it is wanted. `left`: what was not taken, and why. */
  take: (friend: string, job: string, files: string[], all: boolean, yours: string[]) => post<Now & { left: Left[] }>(friend, `jobs/${job}/take`, { files, all, yours }),
  /** Of all with this friend, or of one `job`, also while it works. */
  record: (friend: string, job?: string) => call<{ whole: boolean; entries: RecordLine[] }>(at(friend, job ? `jobs/${job}/record` : 'record')),
}
