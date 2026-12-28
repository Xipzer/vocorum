// The faces of whoever has no picture (src/own-colour.ts) as PNGs, for an alert: the system draws no SVG there.
// `node --import tsx scripts/plain-faces.ts` writes src/plain-faces.ts; tests/plain-faces.test.ts fails while it is not what this draws.
import { writeFileSync } from 'node:fs'
import sharp from 'sharp'
import { COLOURS, drawn } from '../src/own-colour.ts'

/** A little more than an alert is drawn at on any device. */
const SIDE = 192

const faces = await Promise.all(COLOURS.map((colour) => sharp(Buffer.from(drawn(colour))).resize(SIDE).png({ palette: true, colours: 32, compressionLevel: 9 }).toBuffer()))
writeFileSync(new URL('../src/plain-faces.ts', import.meta.url), `// Written by scripts/plain-faces.ts: what own-colour.ts draws, as PNGs, in the order of its colours.
export const PLAIN_FACES = [
${faces.map((png) => `  '${png.toString('base64')}',`).join('\n')}
].map((png) => Buffer.from(png, 'base64'))
`)
