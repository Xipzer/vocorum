// A page that has been open for a day shows what a page opened now shows. Agents work, ask, queue, rename and close, he reads
// and pins on another device, lines are cut and held back, a phone sleeps and the hub starts again, while four pages stay open;
// after each stretch a page is opened at the same address beside each of them, and whatever the two draw otherwise is a fault.
// Two things are not: what is his own (what he folded, typed or where he scrolled) and clocks (lived-kit.ts names them).
// A round plays one short day, another one each time; the night all of them. LIVED_SEEDS=7,8 LIVED_STRETCHES=12 plays others and
// longer ones, LIVED_LOG=<file> writes down what was played and found.
import fs from 'node:fs'
import { expect, test } from 'vitest'
import { ready } from './fold-kit.ts'
import { inTurn } from './helpers.ts'
import { agreed, apart, judge, startLived, type Find } from './lived-kit.ts'

const KINDS = ['lost', 'late', 'sleep', 'restart', 'calm', 'all'] as const
const seeds = process.env['LIVED_SEEDS']?.split(',').map(Number) ?? inTurn([1, 2, 3, 4, 5, 6], 1)
const stretches = Number(process.env['LIVED_STRETCHES'] ?? 4), each = Number(process.env['LIVED_EVENTS'] ?? 60)
const LOG = process.env['LIVED_LOG']
const say = (line: string) => { if (LOG) fs.appendFileSync(LOG, `${line}\n`) }
const told = (x: Find) => `${x.page}, ${x.part}\n   ${x.part.startsWith('two answers') ? '' : x.part.startsWith('behind') ? `lived ${x.lived}\n   fresh ${x.fresh}` : apart(x.lived, x.fresh)}`

// A fault comes again with its day; what a round's machine did to one does not.
test.runIf(ready).each(seeds)('after hours of agents, lost lines and restarts an open page says what one opened now says (%i)', { retry: LOG ? 0 : 1, timeout: 1_200_000 }, async (seed) => {
  const day = await startLived({ seed })
  try {
    await day.live('computer', 'desktop', { walks: true })
    await day.live('phone', 'phone')
    await day.live('narrow phone', { width: 360, height: 740 }, { walks: true })
    await day.live('iPad', { width: 1180, height: 820 })
    const finds: string[] = []
    for (let s = 0; s < stretches; s++) {
      const kind = KINDS[(s + (stretches < KINDS.length ? seed : 0)) % KINDS.length]!, is = (...kinds: string[]) => kinds.includes(kind) || kind === 'all'
      const asleep = is('sleep') ? day.pages.slice(1) : [], cut = is('lost') ? day.pages.filter(() => day.r.chance(0.7)) : []
      for (const one of day.pages) {
        one.line.late = is('late') ? 1500 : 0
        if (one.walks) await day.visit(one)
      }
      await day.play(each / 3)
      for (const one of cut) await one.line.lose()
      for (const one of asleep) await one.line.sleep()
      await day.play(each / 3, false)
      if (is('restart')) await day.restart()
      for (const one of asleep) await one.line.wake()
      for (const one of cut) await one.line.back()
      await day.play(each / 3, false)
      for (const one of day.pages) one.line.late = 0
      await day.rest()
      // Every page's own lists, also those behind a button, once: at the end, and in a longer day every other time.
      const doors = s === stretches - 1 || s % 2 === 1 && stretches > 6
      const look = async (doors: boolean) => (await Promise.all(day.pages.map((one) => judge(day, one, doors)))).flat()
      // Looked at twice: on a busy computer something can still be on its way.
      const first = await look(doors), still = new Set((first.length ? await look(doors) : []).map((x) => `${x.page} ${x.part}`))
      const found = first.filter((x) => still.has(`${x.page} ${x.part}`)).map(told)
      say(`${seed}.${s} ${kind}: ${day.played.length} events, ${found.length} finds, ${agreed} places\n${found.join('\n')}`)
      finds.push(...found.map((find) => `after ${day.played.length} events (${kind}): ${find}`))
    }
    if (LOG) fs.writeFileSync(`${LOG}.${seed}.played`, day.played.join('\n'))
    expect(finds).toEqual([])
    // The places of one page were held against each other too.
    expect(agreed).toBeGreaterThan(20)
  } finally { await day.stop() }
})
