// Builds the Workspace starter kit into the web build: every web/workspace-kit/v<N>/ folder is
// copied as it is to dist/workspace-kit/v<N>/, and dist/workspace-kit/manifest.json names each
// version, its files and their sha256. Versions are never rewritten by the build, so a page made
// against v1 keeps drawing the same once v2 exists (README.md, "Versions").
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Plugin } from 'vite'

const source = import.meta.dirname

export type KitManifest = {
  latest: string
  versions: Array<{ version: string; files: Array<{ path: string; bytes: number; sha256: string }> }>
}

function walk(dir: string, base = dir): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? walk(path.join(dir, entry.name), base) : entry.isFile() ? [path.relative(base, path.join(dir, entry.name)).split(path.sep).join('/')] : []))
    .sort()
}

/** The kit's versions in order (v1, v2, …) with their files' bytes. */
export function kitVersions(dir = source): Array<{ version: string; files: Array<{ path: string; data: Buffer }> }> {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^v\d+$/.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
    .map((version) => ({ version, files: walk(path.join(dir, version)).map((file) => ({ path: file, data: fs.readFileSync(path.join(dir, version, file)) })) }))
}

export function kitManifest(versions = kitVersions()): KitManifest {
  return {
    latest: versions.at(-1)?.version ?? '',
    versions: versions.map(({ version, files }) => ({
      version,
      files: files.map((file) => ({ path: file.path, bytes: file.data.length, sha256: crypto.createHash('sha256').update(file.data).digest('hex') })),
    })),
  }
}

/** Vite plugin: emits the kit beside the app, only in the app's own build (web/dist). */
export function workspaceKit(appOutDir: string): Plugin {
  let outDir = ''
  return {
    name: 'vocorum-workspace-kit',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir)
    },
    generateBundle() {
      if (outDir !== path.resolve(appOutDir)) return
      const versions = kitVersions()
      for (const { version, files } of versions) {
        for (const file of files) this.emitFile({ type: 'asset', fileName: `workspace-kit/${version}/${file.path}`, source: file.data })
      }
      this.emitFile({ type: 'asset', fileName: 'workspace-kit/manifest.json', source: `${JSON.stringify(kitManifest(versions), null, 2)}\n` })
    },
  }
}
