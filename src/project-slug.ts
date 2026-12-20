// The folder of a new project, from the name he typed: lowercase, accents dropped, runs of anything
// but a-z 0-9 _ - one dash, no dash at either end, at most 64. The hub makes it (machine-projects.ts)
// and the app shows it before (web/src/NewProject.tsx): one rule for both, with no imports.
export function projectSlug(name: string) {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '')
}
