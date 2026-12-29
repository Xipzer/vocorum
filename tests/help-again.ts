// The nightly look at the films of Help: takes the stills of every topic anew, lays them beside those of its films, and films again
// what the app draws otherwise by now. Says which; nothing changed ends with 3, so that nobody is called for it.
//   npx tsx tests/help-again.ts <folder of the films> <folder to work in> [how many at once]
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { TOPICS } from '../src/help/topics.ts'

const [films, work, most = '4'] = process.argv.slice(2) as [string, string, string?]
const KINDS = { computer: 'computer', iPhone: 'phone', iPad: 'tablet' } as const
type Device = keyof typeof KINDS
/** A time of day, an age and a count differ every night: so many of a hundred points may, in the first picture and in the last. Measured on 372
 *  pictures of an unchanged app: 0.3 and 1.2 at most. Rows 3 px lower make 0.8 to 1.3 in the first, other hues of the buttons 1 to 3.4. A word that
 *  is renamed stays under it. */
const MAY = [0.5, 1.5] as const
const run = (into: string, id: string, device: Device, ...more: string[]) => new Promise<string>((done) => {
  execFile('npx', ['tsx', path.join(import.meta.dirname, 'help-film.ts'), into, id, device, ...more], { timeout: 1_800_000, maxBuffer: 1e8 }, (failed, out, err) => done(failed ? (/^Error: .*$/m.exec(err)?.[0] ?? failed.message.split('\n')[0]!) : ''))
})
const small = (file: string) => sharp(file).resize(480, 300, { fit: 'fill' }).removeAlpha().toColourspace('srgb').raw().toBuffer()
async function differs(a: string, b: string) {
  const [one, two] = await Promise.all([small(a), small(b)])
  let off = 0
  for (let i = 0; i < one.length; i += 3) if ([0, 1, 2].some((c) => Math.abs(one[i + c]! - two[i + c]!) > 24)) off++
  return 300 * off / one.length
}

const todo = TOPICS.flatMap(({ id }) => (Object.keys(KINDS) as Device[]).filter((d) => fs.existsSync(path.join(films, id, `${KINDS[d]}.mp4`))).map((device) => ({ id, device })))
const lines: string[] = []
let filmed = 0
await Promise.all(Array.from({ length: Number(most) }, async () => {
  for (let one; (one = todo.shift());) {
    const { id, device } = one, kind = KINDS[device]
    const wrong = await run(work, id, device, '--stills') && await run(work, id, device, '--stills')
    if (wrong) { lines.push(`${id} ${device}: could not be taken, ${wrong}`); continue }
    const off = await Promise.all(['', '-end'].map((end) => differs(path.join(films, id, `${kind}${end}.webp`), path.join(work, id, `${kind}${end}.webp`))))
    if (process.env['HELP_SAYS']) console.log(id, device, off.map((n) => n.toFixed(2)).join(' '))
    if (off.every((n, i) => n <= MAY[i]!)) continue
    const failed = process.env['HELP_ONLY_LOOKS'] ? '' : await run(films, id, device)
    lines.push(`${id} ${device}: ${failed ? `looks different, and could not be filmed, ${failed}` : 'filmed again'}`)
    if (!failed) filmed++
  }
}))
console.log(lines.length ? `${filmed} films made again.\n${lines.sort().join('\n')}` : 'All films show the app as it is.')
process.exit(lines.length ? 0 : 3)
