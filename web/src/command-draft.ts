// A bot's command he is filling in. Its text is kept as any words in the box are (draft.ts); here is which command it
// is and what he picked in it, without which the text would come back as the words of a message.
import { draftOf } from './input-owner.ts'
import { keepText } from './keep-text.ts'
import type { CommandForm } from './outbox.ts'

const keyOf = (channelId: string) => `command:${draftOf(channelId).slice('draft:'.length)}`
// With the bytes of its files, for as long as this page is open. On the device a file is the one the hub has.
const here = new Map<string, CommandForm>()

export function keepCommand(channelId: string, form: CommandForm | null) {
  const key = keyOf(channelId)
  if (form) here.set(key, form)
  else here.delete(key)
  try {
    if (form) keepText(key, JSON.stringify(form, (k, v) => k === 'blob' ? undefined : v))
    else if (localStorage.getItem(key) !== null) localStorage.removeItem(key)
  } catch { /* kept for as long as this page is open */ }
}
const named = (v: unknown, field: string) => Boolean(v) && typeof v === 'object' && Object.values(v!).every((e) => typeof e?.[field] === 'string')
/** The command these words of the chat are, if they are one he was filling in. */
export function keptCommand(channelId: string, text: string): CommandForm | null {
  const key = keyOf(channelId), mine = here.get(key)
  if (mine?.text === text) return mine
  try {
    const f = JSON.parse(localStorage.getItem(key) ?? 'null') as CommandForm | null
    return f?.text === text && typeof f.id === 'string' && typeof f.name === 'string' && named(f.picked, 'value') && named(f.files, 'name') ? f : null
  } catch { return null }
}
