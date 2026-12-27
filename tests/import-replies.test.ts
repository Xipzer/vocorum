// Which posts of a machine's Discord bot the hub has already, told by their words (discord/replies.ts).
import { expect, test } from 'vitest'
import { alreadyDrawn, type Drawn, type Post } from '../src/discord/replies.ts'
import { snowflakeAt } from '../src/discord/rest.ts'

const T = Date.UTC(2026, 0, 5, 12)
const MIN = 60
const post = (seconds: number, content: string, more: Partial<Post> = {}): Post => ({ id: snowflakeAt(T + seconds * 1000), content, ...more })
const drawn = (seconds: number, content: string, more: Partial<Drawn> = {}): Drawn => ({ at: T + seconds * 1000, typed: false, content, ...more })
// What comes across: the content of every post that is not held.
const comes = (posts: Post[], here: Drawn[]) => {
  const held = alreadyDrawn(posts, here)
  return posts.filter((p) => !held.has(p.id)).map((p) => p.content)
}
const sentence = (i: number) => `Bed ${i} has had its water and the soil is loose again.`
const words = (n: number, from = 0) => Array.from({ length: n }, (_, i) => sentence(i + from))

test('ids of people, emoji and commands, names for ids and white space make no other message', () => {
  expect(comes([
    post(0, 'Ask <@111> or <@!222> about  the <:rose:333> bed,\nthen </water:444>.'),
    post(10, 'Look in <#555>.'),
  ], [
    drawn(1, 'Ask <@999> or @sam about the <:rose:888> bed,\n\nthen </water:777>. '),
    drawn(11, 'Look in <#666>.'),
  ])).toEqual([])
})

test('one to one, the nearest first, and near in time only', () => {
  expect(comes([post(0, 'ok'), post(5, 'ok'), post(9, 'ok')], [drawn(10, 'ok')])).toEqual(['ok', 'ok'])
  expect(alreadyDrawn([post(0, 'ok'), post(9, 'ok')], [drawn(10, 'ok')])).toEqual(new Set([post(9, '').id]))
  expect(comes([post(10 * MIN, 'ok')], [drawn(0, 'ok')])).toEqual(['ok'])
  expect(comes([post(0, 'The gate is shut.')], [drawn(1, 'The gate is open.')])).toEqual(['The gate is shut.'])
})

test('a hub that was away gets its posts late: they are the same ones, also a long one in parts', () => {
  const [a, b] = [words(30), words(30, 30)]
  expect(comes([post(0, 'The gate is shut.'), post(5, a.join('\n')), post(6, `${b.join('\n')}\nBye.`)], [drawn(40 * MIN, 'The gate is shut.'), drawn(40 * MIN, `${[...a, ...b].join('\n')}\nBye.`)])).toEqual([])
})

test('a long answer cut on Discord: between lines, in a line, in a word, in code', () => {
  const line = words(80).join(' ')
  const cut = line.indexOf('Bed 41')
  expect(comes([post(0, line.slice(0, cut)), post(1, line.slice(cut))], [drawn(2, line)])).toEqual([])
  const word = 'abcdefghij'.repeat(420)
  expect(comes([post(0, word.slice(0, 2000)), post(1, word.slice(2000, 4000)), post(2, word.slice(4000))], [drawn(2, word)])).toEqual([])
  const code = words(60)
  expect(comes([post(0, `Here:\n\`\`\`ts\n${code.slice(0, 30).join('\n')}\n\`\`\``), post(1, `\`\`\`ts\n${code.slice(30).join('\n')}\n\`\`\`\nThat is all.`)], [drawn(2, `Here:\n\`\`\`ts\n${code.join('\n')}\n\`\`\`\nThat is all.`)])).toEqual([])
  // Cut in other places on both sides.
  const [a, b, c] = [words(10).join('\n'), words(10, 10).join('\n'), words(10, 20).join('\n')]
  expect(comes([post(0, `${a}\n${b}`), post(1, c)], [drawn(0, a), drawn(1, `${b}\n${c}`)])).toEqual([])
})

test('a part of a longer text answers for one post, and a word in a line of a short one for none', () => {
  const long = [...words(40), 'Done.'].join('\n')
  expect(comes([post(0, words(40).join('\n')), post(1, 'Done.'), post(2, 'Done.')], [drawn(2, long)])).toEqual(['Done.'])
  expect(comes([post(0, 'ok')], [drawn(1, 'ok, I look at it')])).toEqual(['ok'])
})

test('a prompt the bot repeats is here as the message somebody typed, or as the hub bot repeats it', () => {
  expect(comes([
    post(0, '-# » **sam (Vocorum):** Water the **roses**\n-# and the beans\n-# Queued at position 1. Remove it with /clear-queue position:1'),
    post(20, '-# » **CLI:** Count the pots'),
    post(30, '-# » Merged 2 queued messages'),
    // Changed since, or said aloud.
    post(40, '-# » **sam (Vocorum):** the first words'),
    post(50, '-# » **CLI:** Nobody drew this'),
  ], [
    drawn(0, '# Water the **roses**\nand the beans', { typed: true }),
    drawn(21, '-# » **CLI:** Count the pots\n-# from another machine'),
    drawn(31, '-# » Merged 2 queued messages\n-# **sam** 12:01: first\n-# **robin** 12:02: second'),
    drawn(39, 'the words as they are now', { typed: true }),
  ])).toEqual(['-# » **CLI:** Nobody drew this'])
  // What the agent says is never the person's own message.
  expect(comes([post(1, 'yes')], [drawn(0, 'yes', { typed: true })])).toEqual(['yes'])
})

test('a status line is here when one of its kind is near', () => {
  const lines = [
    post(0, '-# *using maker/big-model ⋅ build*'),
    post(5, '-# thinking · 6s · Counting pots'),
    post(9, '-# ┣ shell _Count the pots_\n-# ┣ shell _Count them again_'),
    post(20, '-# *41s ⋅ 12% ⋅ big-model*'),
    post(21, '-# ✗ The model did not answer'),
  ]
  expect(comes(lines, [
    drawn(1, '-# *using maker/big-model ⋅ build*'),
    drawn(6, '-# thought · 34s · Counting pots'),
    drawn(10, '-# ┣ shell _Count the pots_'),
    drawn(22, '-# *42s ⋅ 13% ⋅ big-model*'),
  ])).toEqual(['-# ✗ The model did not answer'])
  // Words beside a status line are what counts.
  expect(comes([post(0, 'The gate is shut.\n-# *41s*')], [drawn(1, '-# *41s*')])).toHaveLength(1)
})

test('a table by the words in it, a file by its name, a line of Discord\'s own by the hub bot being there', () => {
  const table = (text: string) => [{ type: 17, components: [{ type: 10, content: `**Bed** ${text}` }] }]
  const file = (filename: string) => ({ attachments: [{ id: '1', filename }] })
  expect(alreadyDrawn(
    [post(0, '', { components: table('one') }), post(1, '', { components: table('two') }), post(2, '', file('my_pots.png')), post(3, '', file('gate.png')), post(4, 'Garden', { type: 4 })],
    [drawn(1, '', { components: table('one') }), drawn(3, '', file('my pots.png'))],
  )).toEqual(new Set([post(0, '').id, post(2, '').id, post(4, '').id]))
})

test('what was deleted here stays away with all its parts, and hides nothing else', () => {
  const left = (posts: Post[], here: Drawn[], gone: number[]) => {
    const held = alreadyDrawn(posts, here, gone.map((seconds) => T + seconds * 1000))
    return posts.filter((p) => !held.has(p.id)).map((p) => p.content)
  }
  const long = words(80), parts = [post(0, long.slice(0, 40).join('\n')), post(1, long.slice(40).join('\n'))]
  // Its footer stands here still, nearer in time than itself.
  const footer = '-# *main ⋅ 3s ⋅ model*'
  expect(left([...parts, post(2, footer)], [drawn(2, footer)], [3])).toEqual([])
  // Said while the hub was away, next to an answer that has its own post.
  expect(left([post(0, 'The gate is shut.'), post(100, 'The roses are cut.')], [drawn(0, 'The gate is shut.')], [])).toEqual(['The roses are cut.'])
  expect(left([post(10 * MIN, 'The roses are cut.')], [], [0])).toEqual(['The roses are cut.'])
})

test('progress, a pressed button and a page beside the thread do not come as lines of their own; an error does', () => {
  const here = [drawn(0, '-# ┣ shell _Water the beds_')]
  expect(comes([post(1, '-# Merged 2 queued messages'), post(2, '-# » **CLI (Vocorum):** User clicked: Yes'), post(3, 'Workspace · Bed plan · v2')], here)).toEqual([])
  expect(comes([post(1, '-# ✗ The pump did not answer.')], here)).toEqual(['-# ✗ The pump did not answer.'])
  // While the hub was away nothing of it is here.
  expect(comes([post(900, 'Workspace · Bed plan · v2')], here)).toEqual(['Workspace · Bed plan · v2'])
})
