// The topics of Help in plain text: what an agent answers with (`vocorum guide <words>`), and docs/help.md. Nothing here says a word of
// its own about a feature: topics.ts does.
import { helpAddress } from './link.ts'
import { GROUPS, searchTopics, stepsOf, type Topic } from './topics.ts'

const steps = (list: string[]) => list.map((s, i) => `${i + 1}. ${s}`).join('\n')
/** What it does and how: once where a mouse and a finger do the same. */
function words(t: Topic): string {
  const mouse = steps(stepsOf(t, 'computer')), finger = steps(stepsOf(t, 'touch'))
  return [t.says, t.needs, ...(mouse.toLowerCase().replace(/\bpress\b/g, 'tap') === finger.toLowerCase() ? [mouse] : [`On a computer:\n\n${mouse}`, `On a phone or tablet:\n\n${finger}`])].filter(Boolean).join('\n\n')
}

/** docs/help.md, whole. */
export const helpDoc = () => `<!-- Made from src/help/topics.ts by \`node scripts/help-doc.ts\`. Change the words there. -->
# How do I …

Every feature, by what you want to do. The app has the same in Settings, under Help, where **Show me** leads the way on the screen.
Not everything here is in every Vocorum: what yours does not offer, its own Help leaves out.

${GROUPS.map((g) => `## ${g.title}\n\n${g.topics.map((t) => `### ${t.title}\n\n${words(t)}`).join('\n\n')}`).join('\n\n')}
`

/** For the agent that was asked "how do I …": the topics that fit, the best first. */
export function howTo(asked: string, hub: string): string {
  // A whole sentence has words that no topic knows: then those that know most of it.
  const all = searchTopics(asked), found = (all.length ? all : searchTopics(asked, undefined, true)).slice(0, 3)
  if (!found.length) return `Help has no topic for “${asked.slice(0, 80)}”. Try other words, or one word less. All of them: ${GROUPS.flatMap((g) => g.topics).map((t) => t.title).join('; ')}.`
  return `${found.map((t) => `# ${t.title}\n\nLink: [${t.title}](${helpAddress(hub, t.id)})\n\n${words(t)}`).join('\n\n')}

Answer with what fits in one or two short lines, names as they stand here, and the link: it opens the topic in the app, where **Show me** leads the way.`
}
