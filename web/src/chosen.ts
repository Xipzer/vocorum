import type { Component, Message } from './api.ts'

// Kimaki answers a click on its buttons by editing the message down to one line,
// `-# clicked "<label>"`, with the buttons dropped. As on Discord the choice shows on the
// buttons themselves: the chosen one marked, the rest greyed.
const CLICKED = /^-# clicked "(.+)"$/

export function clickedLabel(message: Pick<Message, 'content' | 'components' | 'author'>): string | null {
  if (!message.author.bot || message.components?.length) return null
  return CLICKED.exec(message.content.trim())?.[1] ?? null
}

// The edit keeps the buttons message it answers when this client saw it before the click.
export function keepAnswered(before: Message, after: Message): Pick<Message, 'buttons_before'> {
  if (!clickedLabel(after)) return {}
  if (before.components?.length && !clickedLabel(before)) return { buttons_before: { content: before.content, components: before.components } }
  return before.buttons_before ? { buttons_before: before.buttons_before } : {}
}

// Every control disabled; the button with the chosen label marked.
export function markChosen(components: Component[], label: string): Component[] {
  return components.map((c) => ({
    ...c,
    disabled: true,
    ...(c.type === 2 && c['label'] === label ? { chosen: true } : {}),
    ...(c['components'] ? { components: markChosen(c['components'], label) } : {}),
  }))
}
