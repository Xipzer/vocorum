import type { Message } from './api.ts'

// Kimaki answers a click on its buttons by editing the message down to one line,
// `-# clicked "<label>"`, with the buttons dropped: shown as it is, as on Discord.
const CLICKED = /^-# clicked "(.+)"$/

export function clickedLabel(message: Pick<Message, 'content' | 'components' | 'author'>): string | null {
  if (!message.author.bot || message.components?.length) return null
  return CLICKED.exec(message.content.trim())?.[1] ?? null
}
