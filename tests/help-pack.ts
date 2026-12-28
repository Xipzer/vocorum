// Makes the packs of Help out of its films (tests/help-film.ts) and writes their list, src/help/films.json.
//   npx tsx tests/help-pack.ts <folder of the films> <folder for the packs>...
//   npx tsx tests/help-pack.ts --seen       a reviewer has looked at every film in the list as it is now
// A topic that has no films in that folder keeps the pack it has. What is not in `seen` is not published.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { TOPICS } from '../src/help/topics.ts'
import { packFile } from '../src/help-films.ts'

const LIST = path.join(import.meta.dirname, '../src/help/films.json'), PARTS = /^(phone|tablet|computer)(-end)?\.(mp4|webm|webp)$/
const [from, ...to] = process.argv.slice(2) as [string, ...string[]], looked = from === '--seen'
const films = JSON.parse(fs.readFileSync(LIST, 'utf8')) as { release: string; seen: string[]; packs: Record<string, { sum: string; size: number; parts: object; at: object }> }
let all = 0
for (const { id } of looked ? [] : TOPICS) {
  const dir = path.join(from, id), names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => PARTS.test(n)).sort() : []
  if (!names.length) continue
  const parts: Record<string, [number, number]> = {}, at: Record<string, number[]> = {}, data: Buffer[] = []
  let size = 0
  for (const name of names) {
    const part = fs.readFileSync(path.join(dir, name)), told = path.join(dir, name.replace('.mp4', '.json'))
    parts[name] = [size, size += part.length]
    data.push(part)
    if (name.endsWith('.mp4')) at[name.split('.')[0]!] = JSON.parse(fs.readFileSync(told, 'utf8')).at
  }
  const pack = Buffer.concat(data), sum = crypto.createHash('sha256').update(pack).digest('hex')
  for (const folder of to) { fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, packFile(sum)), pack) }
  films.packs[id] = { sum, size, parts, at }
  all += size
}
// One topic to a line: a film that changed is one line of a change.
const listed = TOPICS.flatMap((t) => films.packs[t.id]?.sum ?? []), seen = listed.filter((sum) => looked || films.seen.includes(sum.slice(0, 12))).map((sum) => sum.slice(0, 12))
const lines = TOPICS.filter((t) => films.packs[t.id]).map((t) => `    ${JSON.stringify(t.id)}: ${JSON.stringify(films.packs[t.id])}`)
fs.writeFileSync(LIST, `{\n  "release": ${JSON.stringify(films.release)},\n  "seen": ${JSON.stringify(seen)},\n  "packs": {${lines.length ? `\n${lines.join(',\n')}\n  ` : ''}}\n}\n`)
console.log(`${lines.length} topics, ${(all / 1e6).toFixed(1)} MB new, ${seen.length} seen`)
