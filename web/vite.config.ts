import path from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { workspaceKit } from './workspace-kit/build.ts'

// VOCORUM_PROFILE=1 builds with React's profiling renderer, so the stall log can say which
// part of the app a slow event spent its time in. Ordinary builds are unaffected.
const profile = Boolean(process.env.VOCORUM_PROFILE)

const outDir = path.join(import.meta.dirname, 'dist')

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), workspaceKit(outDir)],
  resolve: profile ? { alias: { 'react-dom/client': 'react-dom/profiling' } } : undefined,
  build: { outDir, emptyOutDir: true, sourcemap: false, target: 'es2022' },
})
