// What the window is like, asked in passing: `fits('(pointer: coarse)')`. A part that must hear of a change uses
// useMediaQuery (viewport.ts).

const asked = new Map<string, MediaQueryList>()
// WebKit asks a kept list again only after the page has heard of its new size, and never on a page nobody sees: turned or
// put beside another app meanwhile, it would come back with the old answers.
if (typeof window !== 'undefined') for (const event of ['resize', 'visibilitychange']) window.addEventListener(event, () => asked.clear(), { capture: true })
/** Whether the window is so at this moment. The list is kept: a new `matchMedia` has WebKit read the query and work out
 *  the root's style each time, and that was asked in every frame of a scroll. */
export function fits(query: string): boolean {
  if (document.hidden) return window.matchMedia(query).matches
  let list = asked.get(query)
  if (!list) asked.set(query, (list = window.matchMedia(query)))
  return list.matches
}
