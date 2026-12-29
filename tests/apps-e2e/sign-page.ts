// A signed bundle of the web app (docs/ui-bundles.md) in a hub's folder, whose page writes `marker` on <html>, or, with `dead`, never starts.
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { HUB_API } from '../../src/ui-bundles.ts'

const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex')
const files = (dir: string, base = dir): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name))]))

export function signPage({ folder, dist, key, seq, marker, dead, tamper }: { folder: string; dist: string; key: crypto.KeyObject; seq: number; marker: string; dead?: boolean; tamper?: boolean }) {
  for (const name of ['manifests', 'bundles']) fs.mkdirSync(path.join(folder, name), { recursive: true })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-ui-src-'))
  fs.cpSync(dist, dir, { recursive: true })
  const index = path.join(dir, 'index.html')
  let html = fs.readFileSync(index, 'utf8')
  html = dead ? html.replace(/<script[^>]+type="module"[^>]*><\/script>/, '') : html.replace('<html', `<html data-ui-marker="${marker}"`)
  fs.writeFileSync(index, html)
  const list = files(dir).sort()
  const hashes = Object.fromEntries(list.map((f) => [f, sha(fs.readFileSync(path.join(dir, f)))]))
  if (tamper) fs.appendFileSync(index, '<!-- changed after signing -->')
  const archive = path.join(folder, 'tmp.tgz')
  execFileSync('tar', ['-czf', archive, '--owner=0', '--group=0', '-C', dir, ...list])
  const bundle = fs.readFileSync(archive)
  const bundleSha = sha(bundle)
  fs.renameSync(archive, path.join(folder, 'bundles', bundleSha))
  const manifest = Buffer.from(JSON.stringify({ seq, commit: marker, built_at: new Date().toISOString(), shell: { min: '0.0.0', max: '99.0.0' }, hub_api: HUB_API, bundle_sha256: bundleSha, files: hashes }))
  fs.writeFileSync(path.join(folder, 'manifests', `${seq}.json`), manifest)
  fs.writeFileSync(path.join(folder, 'manifests', `${seq}.sig`), crypto.sign(null, manifest, key).toString('base64'))
  fs.rmSync(dir, { recursive: true, force: true })
}
