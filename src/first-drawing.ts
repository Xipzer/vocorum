// The picture of the first screens, as numbers and lines: Vocorum's V in the middle of its devices. The app draws it so that it
// moves (web/src/first/Stage.tsx), the pages the hub shows by itself draw it at rest (first-page.ts).

/** The icons in it, which are the app's (web/src/icons.tsx): solid, in a square of 24. */
export const SIGNS = {
  server: 'M4.2 3.45h15.6a2.9 2.9 0 0 1 2.9 2.9v1.6a2.9 2.9 0 0 1 -2.9 2.9h-15.6a2.9 2.9 0 0 1 -2.9 -2.9v-1.6a2.9 2.9 0 0 1 2.9 -2.9zM4.2 13.15h15.6a2.9 2.9 0 0 1 2.9 2.9v1.6a2.9 2.9 0 0 1 -2.9 2.9h-15.6a2.9 2.9 0 0 1 -2.9 -2.9v-1.6a2.9 2.9 0 0 1 2.9 -2.9zM14.2 5.8a1.35 1.35 0 1 0 0 2.7a1.35 1.35 0 1 0 0 -2.7zM18.3 5.8a1.35 1.35 0 1 0 0 2.7a1.35 1.35 0 1 0 0 -2.7zM14.2 15.5a1.35 1.35 0 1 0 0 2.7a1.35 1.35 0 1 0 0 -2.7zM18.3 15.5a1.35 1.35 0 1 0 0 2.7a1.35 1.35 0 1 0 0 -2.7z',
  tablet: 'M6.5 1.5h11a3 3 0 0 1 3 3v15a3 3 0 0 1 -3 3h-11a3 3 0 0 1 -3 -3v-15a3 3 0 0 1 3 -3zM10 18.25L14 18.25A0.85 0.85 0 0 1 14 19.95L10 19.95A0.85 0.85 0 0 1 10 18.25z',
  monitor: 'M4.5 2.5h15a3 3 0 0 1 3 3v8.5a3 3 0 0 1 -3 3h-15a3 3 0 0 1 -3 -3v-8.5a3 3 0 0 1 3 -3zM10.1 18.6h3.8v1.33h2.2a.93.93 0 0 1 0 1.87H7.9a.93.93 0 0 1 0-1.87h2.2z',
  laptop: 'M6.2 3.6h11.6a2.9 2.9 0 0 1 2.9 2.9v8.7H3.3V6.5a2.9 2.9 0 0 1 2.9-2.9zM2 17h20a.9.9 0 0 1 .9.9a2.9 2.9 0 0 1-2.9 2.9H4a2.9 2.9 0 0 1-2.9-2.9a.9.9 0 0 1 .9-.9z',
  handset: 'M8.5 1.5h7a3 3 0 0 1 3 3v15a3 3 0 0 1 -3 3h-7a3 3 0 0 1 -3 -3v-15a3 3 0 0 1 3 -3zM10.6 18.25L13.4 18.25A0.85 0.85 0 0 1 13.4 19.95L10.6 19.95A0.85 0.85 0 0 1 10.6 18.25z',
  warn: 'M9.48 3.3a2.9 2.9 0 0 1 5.04 0l7.7 13.6a2.9 2.9 0 0 1-2.52 4.3H4.3a2.9 2.9 0 0 1-2.52-4.3zM13 8.6L13 12.8A1 1 0 0 1 11 12.8L11 8.6A1 1 0 0 1 13 8.6zM12 15.55a1.25 1.25 0 1 0 0 2.5a1.25 1.25 0 1 0 0 -2.5z',
} as const

export const DEVICES = ['tablet', 'monitor', 'laptop', 'handset'] as const
export type Device = (typeof DEVICES)[number]
/** All but the one he holds, in the order of their places. */
export const others = (device: Device) => ['server' as const, ...DEVICES.filter((d) => d !== device)]

/** Where they stand round the V, in degrees: he holds the one below it, the rest are over it from left to right. */
export const AT = [162, 234, 306, 18]
/** From the middle of the V, in px of the picture: where a line begins, where its device stands and how large that is. */
export const WAY = { from: 36, far: 112, size: 40 }
export const OWN = { from: 38, far: 120, size: 52 }
/** The V, in a square of 48, and how large its tile is. */
export const V = 'M12 14 24 34 36 14'
/** The same in a circle, a little lower: its arms end near the rim there and its point far from it, so that in the middle by the
 *  ruler it looks too high. */
export const ROUND_V = 'M12 16 24 36 36 16'
export const TILE = 76
