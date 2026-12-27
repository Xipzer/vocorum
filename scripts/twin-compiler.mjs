// After Prisma has written the twin's client anew (pnpm generate:twin): its compiler comes from query-compiler.ts, where other
// threads make it ready. The client as written spends 70 to 80 ms on the main thread for that, in every start.
import fs from 'node:fs'
import path from 'node:path'

const file = path.resolve(import.meta.dirname, '../vendor/discord-digital-twin/src/generated/internal/class.ts')
let text = fs.readFileSync(file, 'utf8')
for (const [was, is] of [
  [/^async function decodeBase64AsWasm\([\s\S]*?\n}\n\n/m, ''],
  [/getQueryCompilerWasmModule: async \(\) => \{[\s\S]*?\n {2}\},/, 'getQueryCompilerWasmModule: queryCompiler,'],
  [/^import type \* as Prisma /m, "import { queryCompiler } from '../../query-compiler.ts'\n$&"],
]) {
  if (!was.test(text)) throw new Error(`${file} is not as Prisma wrote it before: ${was}`)
  text = text.replace(was, is)
}
fs.writeFileSync(file, text)
