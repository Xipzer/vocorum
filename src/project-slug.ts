// The folder of a new project, from the name he typed: lowercase, accents dropped, runs of anything
// but a-z 0-9 _ - one dash, no dash at either end, at most 64. The hub makes it (machine-projects.ts)
// and the app shows it before (web/src/NewProject.tsx): one rule for both.
import { asTyped } from './letters.ts'

export function projectSlug(name: string) {
  return asTyped(name)
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '')
}

/** Its name has letters that such a folder cannot have. */
export const otherLetters = (name: string) => /(?![\p{Script=Latin}0-9])[\p{L}\p{N}]/u.test(name)

/** The folder of a project by its name. An Arabic or a Chinese one has no letter for it, and a computer takes no others: its folder
 *  has a number, the same each time for the same name. */
export function projectFolder(name: string) {
  const slug = projectSlug(name)
  if (slug || !otherLetters(name)) return slug
  let sum = 2166136261
  for (const one of name.normalize('NFC').trim().toLowerCase()) sum = Math.imul(sum ^ one.codePointAt(0)!, 16777619) >>> 0
  return `project-${sum.toString(36)}`
}
