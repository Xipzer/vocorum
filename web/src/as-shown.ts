// Whether a held press still means what he pressed (Chat.tsx, a press on a row in doubt).
import type { Component, Message } from './api.ts'

// The control with this id among a message's components, at any depth.
export function findControl(components: Component[] | undefined, customId: string): Component | undefined {
  for (const c of components ?? []) {
    const found = c['custom_id'] === customId ? c : findControl(c['components'], customId) ?? (c['accessory'] ? findControl([c['accessory']], customId) : undefined)
    if (found) return found
  }
}
// A press held for a row in doubt goes on only if the row the hub has now asks what he was shown
// when he pressed: the same words (the message's, its embeds' and every text display's), and the
// control with the same id still there, not disabled, and drawn the same (for a select, its options,
// placeholder and bounds too). A bot that answered on another device keeps the ids (it disables the
// buttons) or asks another question with them. Other controls may change: relabelling the other
// button of a pair does not change what this one asks.
export function asShown(pressed: Message, now: Message, customId: string): boolean {
  const was = findControl(pressed.components, customId), is = findControl(now.components, customId)
  if (!was || !is || is['disabled']) return false
  return shownWords(pressed) === shownWords(now) && controlAsDrawn(was) === controlAsDrawn(is)
}
// What a row says: its content, its embeds' words, and the text displays of its components.
function shownWords(m: Message): string {
  const texts: string[] = []
  const walk = (list: Component[] | undefined) => {
    for (const c of list ?? []) {
      if (c.type === 10) texts.push(String(c['content'] ?? ''))
      walk(c['components'])
      if (c['accessory']) walk([c['accessory']])
    }
  }
  walk(m.components)
  const embeds = (m.embeds ?? []).map((e) => [e.title, e.description, e.url, e.author?.name, e.footer?.text, (e.fields ?? []).map((f) => [f.name, f.value])])
  return JSON.stringify([m.content ?? '', embeds, texts])
}
// A control as drawn, whatever order its keys came in, but for whether it is disabled.
function controlAsDrawn(c: Component): string {
  const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).filter((k) => k !== 'disabled').sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])]))
    : v
  return JSON.stringify(sorted(c))
}
