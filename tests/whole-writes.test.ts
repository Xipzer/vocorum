// A file that is written again, or that says by being there that it is whole, is written beside its place, forced onto the disk and
// only then named (src/whole-file.ts): else a computer whose power goes comes back with an empty file under a good name. Who
// writes plainly stands here, with the reason.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const src = path.resolve(import.meta.dirname, '../src')
const PLAIN = new Map(Object.entries({
  'a file for one run, or for a folder that is not named before all in it is on the disk': ['agent-update.ts', 'backup.ts', 'ca.ts', 'kimaki-setup.ts', 'night-copy.ts', 'pass-lock.ts', 'room/files.ts', 'room/host.ts', 'room/room.ts', 'talk-best.ts', 'talk-card.ts', 'talk-setup.ts', 'update-trust.ts', 'voice-note-setup.ts', 'voice-note-writer.ts', 'zip-take.ts', 'ffmpeg.ts', 'restic.ts', 'windows-runtime.ts', 'discord/import.ts', 'discord/theirs.ts', 'platform.ts'],
  'forced onto the disk where it stands': ['agent-keep.ts', 'attachments.ts', 'dock-listener.ts', 'update-stage.ts', 'upload-parts.ts', 'lossless.ts', 'page-parts.ts', 'ui-difference.mjs'],
  'who runs now: nothing of it holds after the computer was off': ['folder-owner.ts', 'update-cut.ts'],
  'made again at the next start or press, whatever is in it': ['connect-machine.ts', 'first-start.ts', 'first-start/make.mjs', 'gets.ts', 'setup.ts', 'own-command.ts', 'admin.ts', 'talk-run.ts'],
  'folders and programs that change places, each step undone by the next start': ['updates.ts', 'machine-projects.ts', 'photo-place.ts', 'app-releases.ts'],
  'what somebody asked for by hand and sees at once': ['leave.ts', 'discord/purge.ts', 'cli.ts'],
  'only a trial': ['room/prove.ts', 'pass-door/pass-probe.mjs'],
}).flatMap(([why, files]) => files.map((file) => [file, why] as const)))

test('nothing else writes a file plainly', () => {
  const plain = (fs.readdirSync(src, { recursive: true }) as string[]).map((file) => file.replaceAll('\\', '/')).filter((file) => /\.(ts|mjs)$/.test(file) && file !== 'whole-file.ts' && file !== 'cli-help.ts'
    && /\b(writeFile(Sync)?|renameSync|rename|createWriteStream|copyFile(Sync)?)\(/.test(fs.readFileSync(path.join(src, file), 'utf8').replace(/^\s*\/\/.*$/gm, '')))
  expect(plain.filter((file) => !PLAIN.has(file)), 'use writeWhole or takePlace').toEqual([])
  expect([...PLAIN.keys()].filter((file) => !plain.includes(file)), 'these write nothing plainly any more').toEqual([])
})
