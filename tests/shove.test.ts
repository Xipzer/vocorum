// The ring of a button that works comes in from the left edge and shoves the words out at the right (Xipz, 23 Dec).
import { expect, test } from 'vitest'
import { shoved } from '../web/src/shove-way.ts'

// Button, words and ring as they are drawn: a small bot button, a dialog's, a long one, a phone's whole width, an icon alone.
for (const [width, label, ring] of [[41, 17, 18], [68, 44, 18], [100, 34, 18], [167, 135, 18], [340, 110, 18], [340, 54, 18], [99, 67, 16], [129, 129, 16], [34, 18, 16]] as const)
  test(`one movement, touching, in a button ${width} wide with words of ${label}`, () => {
    const left = (width - label) / 2, at = shoved(width, { left }, ring)
    // The ring's right edge and the words' left one.
    const edge = at.ring.map((x) => (width + ring) / 2 + x), words = at.words.map((x) => left + x)
    // It starts unseen and the words at rest; it ends in the middle and the words are out, in the same moment.
    expect([edge[0], words[0]]).toEqual([0, left])
    expect([at.ring.at(-1), words.at(-1)]).toEqual([0, width])
    // Both only ever go to the right, and the ring never runs into them.
    for (let i = 1; i < edge.length; i++) {
      expect(edge[i]!).toBeGreaterThan(edge[i - 1]!)
      expect(words[i]!).toBeGreaterThanOrEqual(words[i - 1]!)
      expect(words[i]! - edge[i]!).toBeGreaterThan(Math.min(4, left) - 0.1)
    }
    // They wait for the ring, and go when it is there.
    const met = words.findIndex((x) => x > left)
    expect(words[met - 1]! - edge[met - 1]!).toBeLessThan(4 + (width + ring) / 15)
  })
