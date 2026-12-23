import type { Component, Message } from './api.ts'

// Kimaki answers a click on its buttons by editing the message down to one line,
// `-# clicked "<label>"`, with the buttons dropped. In their place a small marker: the label
// with a tick, in the colour of the button that was pressed: the hub keeps it at the press, and a client that
// saw the buttons knows it itself.
const CLICKED = /^-# clicked "(.+)"$/

export function clickedLabel(message: Pick<Message, 'content' | 'components' | 'author'>): string | null {
  if (!message.author.bot || message.components?.length) return null
  return CLICKED.exec(message.content.trim())?.[1] ?? null
}

const styleOf = (components: Component[] | undefined, label: string): number | undefined => {
  for (const c of components ?? []) {
    if (c.type === 2 && c['label'] === label) return c['style']
    const inner = styleOf(c['components'], label)
    if (inner !== undefined) return inner
  }
  return undefined
}

// The edit that answers a click keeps the pressed button's style, from the message before it.
export function keepClicked(before: Message, after: Message): Pick<Message, 'clicked_style'> {
  const label = clickedLabel(after)
  if (!label) return {}
  const style = styleOf(before.components, label) ?? after.clicked_style ?? before.clicked_style
  return style === undefined ? {} : { clicked_style: style }
}
