// The colour of whoever has no picture, with the app's sign on it: a grey circle with a letter says neither who it is nor that
// a picture is missing. Discord's six, but a teal for its grey, and chosen as Discord does: whoever came over from there keeps theirs.
import { V } from './first-drawing.ts'

const COLOURS = ['#5865f2', '#2b98a6', '#3ba55c', '#eeaa42', '#e0565b', '#c45ab3']

/** By the id of a person or a bot. A computer's is by its name (several share one bot), however it is written. */
export function ownColour(of: string): string {
  let n = /^\d{15,20}$/.test(of) ? Number(BigInt(of) >> 22n) : 0
  if (!n) for (const sign of of.toLowerCase()) n = (n * 31 + sign.codePointAt(0)!) >>> 0
  return COLOURS[n % COLOURS.length]!
}

/** The same as a picture by itself, where only an address is taken (the face of a call). */
export const ownPicture = (of: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" fill="${ownColour(of)}"/><path d="${V}" fill="none" stroke="#fff" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`)}`
