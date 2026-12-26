// What a message says, for a line that has room for its words alone: its text, else what stands inside its components.
// A table and a callout have no other words.
import { coverBoxes } from './spoiler-text.ts'

type Part = { type?: unknown; content?: unknown; components?: unknown; accessory?: unknown } | null | undefined

/** The text a message carries inside its components (Discord's text displays, at any depth), each on lines of its own. */
export function componentText(components: unknown): string {
  if (!Array.isArray(components)) return ''
  return (components as Part[])
    .flatMap((c) => (c && typeof c === 'object' ? [c.type === 10 && typeof c.content === 'string' ? c.content : '', componentText(c.components), componentText([c.accessory])] : []))
    .filter((text) => text.trim())
    .join('\n')
}

/** Its components are parsed or as stored. A box its bot sent as a spoiler says only that it is one. */
export function messageWords({ content, components }: { content?: string | null; components?: unknown }): string {
  if (content?.trim()) return content
  if (typeof components === 'string') {
    try { components = JSON.parse(components) } catch { return '' }
  }
  return componentText(coverBoxes(components))
}
