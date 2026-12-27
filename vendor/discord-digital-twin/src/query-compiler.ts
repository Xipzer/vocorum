// The part of Prisma that turns a question into SQL is WebAssembly, made ready once a run: 70 to 80 ms that the generated client
// spends on the main thread, at the first question. Here other threads do it, from when it is first asked for: a hub that starts
// asks before it loads the rest of itself.
const { compile } = (globalThis as unknown as { WebAssembly: { compile(bytes: Uint8Array): Promise<WebAssembly.Module> } }).WebAssembly
let ready: Promise<WebAssembly.Module> | undefined

// Text in the package; in the hub's build (scripts/build.mjs) what reads the bytes.
const bytes = async (code: string | (() => Promise<Uint8Array>)) => (typeof code === 'string' ? Buffer.from(code, 'base64') : code())
export const queryCompiler = () => (ready ??= read().catch((error) => {
  ready = undefined // A read that failed is tried again at the next question.
  throw error
}))
// @ts-expect-error Prisma has no types for this file.
const read = async () => compile(await bytes((await import('@prisma/client/runtime/query_compiler_fast_bg.sqlite.wasm-base64.mjs')).wasm))
