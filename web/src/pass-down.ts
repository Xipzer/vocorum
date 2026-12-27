// Properties written on one element and taken by name by a few of its descendants
// (`--x: inherit` in the stylesheets on a property registered with `inherits: false`, so that
// moving them styles those few parts again and not everything inside).
//
// WebKit (iPhone, iPad, Safari) does not style a descendant again when the value it takes by
// name changes on its parent: the part keeps the value it had when it was first styled. That
// left the + drawer's dock where the drawer stood at half height after it was drawn up, the
// chat's list where it was before the keyboard came, and the emoji picker's categories behind
// a finger. So the value is written on the parts that take it as well, here, for every such
// property: a writer calls passDown() instead of setting the property on the parent alone.

/** Who takes each property by name, under the element it is written on. Keep in step with the
 *  `--x: inherit` lines in the stylesheets. */
const TAKERS: Record<string, string> = {
  '--kb-lift': ':scope > .chat-foot',
  '--kb-list': ':scope > .chat-history',
  '--kb-spacer': ':scope > .chat-history',
  '--kb-up': ':scope > :is(.rail, .side-main, .list-ground), .list-ground > i, .side-main > :is(.channel-list, .list-pill-dock.bottom)',
  '--attach-down': '.attach-bar, .emoji-drawer, .emoji-body, .emoji-rail',
  '--sheet-dy': '.emoji-body, .emoji-rail, .choice-foot',
  '--sheet-clock': '.emoji-body, .emoji-rail, .choice-foot',
}

export const PASSED_DOWN = Object.keys(TAKERS)

/** Writes `name` on `host` and on the parts under it that take it by name; null removes it. */
export function passDown(host: HTMLElement, name: string, value: string | null) {
  const takers = TAKERS[name]
  const all = takers ? [host, ...host.querySelectorAll<HTMLElement>(takers)] : [host]
  for (const el of all) {
    if (value === null) el.style.removeProperty(name)
    else if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value)
  }
}
