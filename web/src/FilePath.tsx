// A path in a sentence ("docs/report.md", "src/app.ts:41") that names a file of this chat: a press opens that file, at the line it
// names. Any other path is on a computer this app cannot read from, and stays words.

import { useContext, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import type { Message } from './api.ts'
import { openInWorkspace, showsInWorkspace } from './board-route.ts'
import { isSpoiler, listedFiles } from './spoiler-file.ts'
import { useStore } from './store.ts'
import { MessagePlace } from './video-copy.ts'

const NAMES = /^(?:[^\s:]*[/\\])?([^\s:/\\]+\.[A-Za-z][A-Za-z0-9]{0,8})(?::(\d+)(?:[-:]\d+)?)?$/

const NONE: Message[] = []
type Read = { files: Map<string, { id: string; at: number }[]>; at: Map<string, number> }
// Read once for a chat as it stands.
const known = new WeakMap<readonly Message[], Read>()
function read(list: readonly Message[]) {
  let all = known.get(list)
  if (!all) {
    all = { files: new Map(), at: new Map() }
    for (const [at, message] of list.entries()) {
      all.at.set(message.id, at)
      for (const a of listedFiles(message)) if (!isSpoiler(a) && a.url && showsInWorkspace(a)) {
        const name = a.filename.toLowerCase()
        all.files.set(name, [...all.files.get(name) ?? [], { id: a.id, at }])
      }
    }
    known.set(list, all)
  }
  return all
}

/** The file a message means by a name: the newest one there was when it was written, else the one its writer sent right after it. */
export function fileMeant(list: readonly Message[], name: string, messageId: string): string | undefined {
  const { files, at } = read(list), all = files.get(name), here = at.get(messageId)
  if (!all || here === undefined) return undefined
  const after = all.find((one) => one.at > here)
  return (all.findLast((one) => one.at <= here) ?? (after && after.at <= here + 3 && list[after.at]!.author.id === list[here]!.author.id ? after : undefined))?.id
}

type Words = { code?: boolean; className?: string; children: ReactNode }
const Plain = ({ code, className, children }: Words) => code ? <code className={className}>{children}</code> : <span className={className}>{children}</span>

export function FilePath({ path, ...words }: Words & { path: string }) {
  const [, name, line] = NAMES.exec(path) ?? [], place = useContext(MessagePlace)
  return name && place ? <Named {...words} name={name.toLowerCase()} line={line} place={place} /> : <Plain {...words} />
}

function Named({ name, line, place, ...words }: Words & { name: string; line: string | undefined; place: { channelId: string; messageId: string } }) {
  const file = useStore((d) => fileMeant(d.messages[place.channelId]?.list ?? NONE, name, place.messageId)), Tag = words.code ? 'code' : 'span'
  if (!file) return <Plain {...words} />
  const open = (e: MouseEvent | KeyboardEvent) => {
    if ('key' in e && e.key !== 'Enter' && e.key !== ' ') return
    e.preventDefault()
    e.stopPropagation()
    openInWorkspace(file, line ? Number(line) : undefined)
  }
  return <Tag className={`${words.className ?? ''} file-path`.trim()} role="button" tabIndex={0} data-opens-workspace="" onClick={open} onKeyDown={open}>{words.children}</Tag>
}
