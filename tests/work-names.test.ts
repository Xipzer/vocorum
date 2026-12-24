// A background shell's row says a name: the agent's own, or the short sense of its command (web/src/work-names.ts).
import { expect, test } from 'vitest'
import { workName } from '../web/src/work-names.ts'

test('a name an agent gave stays as it is', () => {
  for (const name of ['Paint rocks, ferns and moss apart', 'Start check, lamps, timing, icons', 'make small copies for the map', 'find photos that show the same beach', 'sort.sh 3, a long name', 'watch for new photos', 'test the map']) {
    expect(workName(name)).toBe(name)
  }
})

test('a raw command is said short: what runs, and where', () => {
  for (const [command, name] of [
    ["cd ~/code/garden; sed -i 's/red/green", 'Edit files in garden'],
    ['cd ~/code/garage; export PA', 'Command in garage'],
    ['cd ~/code/map && nice -n 10 node_modules/.bin/vitest run --maxWorkers=1 tests/a.test.ts', 'vitest in map'],
    ['nohup timeout 900 python3 -u tools/bake.py --all > /tmp/bake.log 2>&1 &', 'bake.py'],
    ['pnpm run build:web', 'pnpm build:web'],
    ['A=1 B="two words" cargo build --release', 'cargo build'],
    ['git fetch && make -j8', 'git fetch'],
    ['while kill -0 123; do sleep 5; done', 'Wait for a process'],
    ['until [ -f done ]; do sleep 5; done; ./render.sh', 'render.sh'],
    ['cd "$HOME/my photos" && ls -la', 'List files in my photos'],
    ["bash -c 'echo hi'", 'Command'],
    ['./tools/far --tree . tests/a.test.ts', 'far'],
    ['sleep 600', 'Command'],
  ]) expect(workName(command!), command).toBe(name)
})
