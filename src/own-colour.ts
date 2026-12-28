// The colour of whoever has no picture, with the app's sign on it: a grey circle with a letter says neither who it is nor that
// a picture is missing. Discord's six, but a teal for its grey, and chosen as Discord does: whoever came over from there keeps theirs.
import { ROUND_V } from './first-drawing.ts'

export const COLOURS = ['#5865f2', '#2b98a6', '#3ba55c', '#eeaa42', '#e0565b', '#c45ab3']

/** Which of them: by the id of a person or a bot. A computer's is by its name (several share one bot), however it is written. */
export function ownNumber(of: string): number {
  let n = /^\d{15,20}$/.test(of) ? Number(BigInt(of) >> 22n) : 0
  if (!n) for (const sign of of.toLowerCase()) n = (n * 31 + sign.codePointAt(0)!) >>> 0
  return n % COLOURS.length
}
export const ownColour = (of: string): string => COLOURS[ownNumber(of)]!

/** One of them with the sign on it, drawn. Every place that shows it cuts it round. */
export const drawn = (colour: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" fill="${colour}"/><path d="${ROUND_V}" fill="none" stroke="#fff" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`
/** The same as a picture by itself, where only an address is taken (the face of a call). */
export const ownPicture = (of: string) => `data:image/svg+xml,${encodeURIComponent(drawn(ownColour(of)))}`
