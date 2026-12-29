// The sums of the style and the script in pages/connect.html, in its own policy. `node scripts/connect-page.ts`.
import crypto from 'node:crypto'
import fs from 'node:fs'

export const FILE = new URL('../pages/connect.html', import.meta.url)
export function withSums(page: string) {
  for (const kind of ['style', 'script']) {
    const [, body] = new RegExp(`<${kind}>([\\s\\S]*?)</${kind}>`).exec(page)!
    page = page.replace(new RegExp(`${kind}-src '[^']*'`), () => `${kind}-src 'sha256-${crypto.createHash('sha256').update(body!).digest('base64')}'`)
  }
  return page
}
if (process.argv[1] === new URL(import.meta.url).pathname) fs.writeFileSync(FILE, withSums(fs.readFileSync(FILE, 'utf8')))
