import path from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import type { Plugin } from 'vite'
import { lastInput } from './last-input-css.ts'
import { keyedRules } from './keyed-css.ts'
import { workspaceKit } from './workspace-kit/build.ts'

// pdf.js's standard fonts and CJK character maps (pdf.ts), served from the app under /assets/ in a
// folder named by pdf.js's version, so a PDF draws offline and in the apps with nothing fetched
// from elsewhere.
function pdfAssets(): Plugin {
  const from = path.join(import.meta.dirname, '../node_modules/pdfjs-dist')
  const { version } = JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf8')) as { version: string }
  return {
    name: 'vocorum-pdf-assets',
    apply: 'build',
    generateBundle() {
      for (const dir of ['standard_fonts', 'cmaps'])
        for (const file of fs.readdirSync(path.join(from, dir))) this.emitFile({ type: 'asset', fileName: `assets/pdfjs-${version}/${dir}/${file}`, source: fs.readFileSync(path.join(from, dir, file)) })
    },
  }
}

// VOCORUM_PROFILE=1 builds with React's profiling renderer, so the stall log can say which
// part of the app a slow event spent its time in. Ordinary builds are unaffected.
const profile = Boolean(process.env.VOCORUM_PROFILE)

const outDir = path.join(import.meta.dirname, 'dist')

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), workspaceKit(outDir), pdfAssets()],
  css: { postcss: { plugins: [lastInput(), keyedRules()] } },
  resolve: profile ? { alias: { 'react-dom/client': 'react-dom/profiling' } } : undefined,
  // No stand-in for browsers without modulepreload (the Linux app's): it listens to every change of the page for as long as the app
  // runs, to fetch one part a moment sooner that is loaded without it too.
  build: { outDir, emptyOutDir: true, sourcemap: false, target: 'es2022', modulePreload: { polyfill: false } },
})
