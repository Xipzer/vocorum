// The twin's database client is generated from its schema and kept in the repository, so an install
// needs no generator. This fails when the schema changed and the client was not made again.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const twin = path.join(import.meta.dirname, '..', 'vendor', 'discord-digital-twin')

test('the kept database client was generated from the schema as it is now', () => {
  const source = fs.readFileSync(path.join(twin, 'src', 'generated', 'internal', 'class.ts'), 'utf8')
  const inline = /"inlineSchema": ("(?:[^"\\]|\\.)*")/.exec(source)?.[1]
  expect(inline, 'the generated client names its schema').toBeTruthy()
  // The generator aligns columns its own way: compare what is said, not the spacing.
  const said = (schema: string) => schema.split('\n').map((line) => line.trim().replace(/\s+/g, ' ')).filter(Boolean).join('\n')
  expect(said(JSON.parse(inline!) as string), 'run: pnpm generate:twin').toBe(said(fs.readFileSync(path.join(twin, 'schema.prisma'), 'utf8')))
})

test('an install does not generate anything or bring the generator', () => {
  const root = JSON.parse(fs.readFileSync(path.join(twin, '..', '..', 'package.json'), 'utf8')) as { scripts: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
  const own = JSON.parse(fs.readFileSync(path.join(twin, 'package.json'), 'utf8')) as typeof root
  for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) expect(root.scripts[hook] ?? '').not.toContain('prisma')
  for (const pkg of [root, own]) expect({ ...pkg.dependencies, ...pkg.devDependencies }).not.toHaveProperty('prisma')
})
