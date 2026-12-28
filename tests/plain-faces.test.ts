// The PNGs an alert names are what the app draws for whoever has no picture (scripts/plain-faces.ts writes them).
import sharp from 'sharp'
import { expect, test } from 'vitest'
import { COLOURS, drawn } from '../src/own-colour.ts'
import { PLAIN_FACES } from '../src/plain-faces.ts'

test('each is its colour with the sign, as the app draws it', async () => {
  expect(PLAIN_FACES).toHaveLength(COLOURS.length)
  for (const [n, colour] of COLOURS.entries()) {
    const { width } = await sharp(PLAIN_FACES[n]).metadata()
    const [had, now] = await Promise.all([sharp(PLAIN_FACES[n]), sharp(Buffer.from(drawn(colour))).resize(width)].map((s) => s.removeAlpha().raw().toBuffer()))
    expect(had!.length).toBe(now!.length)
    // A few shades stand for all at the edges of the lines.
    expect(had!.reduce((most, one, i) => Math.max(most, Math.abs(one - now![i]!)), 0), `${colour}: run scripts/plain-faces.ts`).toBeLessThan(16)
    expect(PLAIN_FACES[n]!.length).toBeLessThan(4096)
  }
})
