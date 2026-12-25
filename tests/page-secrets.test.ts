// What stops a page that an agent publishes, and what does not: a name alone is no secret in code, a key or a password is.
import fs from 'node:fs'
import path from 'node:path'
import { transform, transformSync } from 'esbuild'
import { expect, test } from 'vitest'
import { pageSecrets, textSecrets } from '../src/page-secrets.ts'

const page = (code: string, type = '') => `<!doctype html>\n<title>A game</title>\n<script${type}>\n${code}\n</script>\n<p>Drive</p>\n`
// A key by its shape, put together here so that no scan takes it for one.
const shaped = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_')
const names = (html: string) => pageSecrets(html).map(({ name }) => name)
const refused = (code: string, type = '') => pageSecrets(page(code, type)).length > 0

// Every place a literal can stand in a statement: N is the name, @ the literal.
const spots = ['N = @', 'const N = @;', 'let N = opts.N || @', 'N = opts.N ?? @;', 'const N = f(a, @)', 'const N = f(a, @, b).c;', 'const N = await load(@)', 'f({ N: @, b })', 'f({ size: 1, N: opts.N || @ })', 'const N = ok ? a.b : @', 'const N = ok ? @ : a.b;', 'const N = a.b + @ + c.d;', 'const N = [a.b, @]', 'N = N + @',
  'const N = { prod: @ }', 'const N = { a: b.c, prod: { x: @ } }', 'const N = new Map([[a, @]])', 'function f(N = @) {}', 'f({ N: g(@) })', "const N = '' || @", "const N = a.b || '' || @", 'const N = `${a.b}` + @', 'if (a) { N = b.c || @ }', 'export const N: string = @', 'this.N = this.N || @;', 'f({ "N": @ })', 'env["N"] = @', 'opts.N ||= @',
  'N/**/ = @', 'N /* old */ = /* new */ @', 'N // the old one\n  = @', 'const N =\n  @', 'const N = decode(\n  a,\n  @,\n)', 'form.N.value = @', 'if (N === @) go()', 'if (@ === opts.N) go()', 'storage.setItem("N", @)', 'headers.append("N", @)', 'new Map([["N", @]])', 'const a = 1, N = @', 'for (const x of y) if (x) z.N = @', 'const re = a / b, s = /[/"]\'/; N = @', 'const t = `a ${b ? `c ${d}` : "e"} f`; N = @', '// N = @', '/* N: @ */', 'const s = `N=${""}` + 1; N = @']
const passwords = ['password', 'dbPassword', 'clientSecret', 'dbPass', 'wallet_password', 'adminPwd', 'passphrase'], keys = ['apiKey', 'api_key', 'accessToken', 'authToken', 'privateKey', 'X-Api-Key', 'STRIPE_SECRET_KEY']
const random = ['hunter2hunter2', 'Tr0ub4dor&3', 'q7Zx-91kd', 'abc12345', 'Zx81kQ9fLmN2pR7t']

test('a made-up key or password in the code of a page is found wherever it stands, also in a small one', async () => {
  const missed: string[] = [], smaller: Promise<{ name: string; secret: string; small: string } | null>[] = []
  for (const name of [...passwords, ...keys, 'token', 'key']) for (const spot of spots) for (const secret of [...random, ...(passwords.includes(name) ? ['correct-horse', 'hunter'] : [])]) for (const quote of ["'", '"', '`']) {
    if (/X-|&/.test(name) && !/"N"/.test(spot)) continue
    // In a remark or a comparison the common words need a value that looks like a key, as a chat asks for them.
    if (/^(?:token|key)$/.test(name) && /===|\/\/ N|\/\* N|"N", @|"N": @|\.value/.test(spot)) continue
    if (secret === 'hunter' && /^\/[/*]/.test(spot)) continue
    const code = spot.replaceAll('N', name).replace('@', () => quote + secret + quote)
    if (!refused(code)) missed.push(code)
    if (/^(?:\/|function|export)|\/\//.test(spot) || quote !== '"') continue
    smaller.push(transform(`async function run(a,b,c,d,f,g,ok,opts,load,env,form,go,storage,headers,decode,y,z){ ${code}\n; return [typeof ${/^[\w]+$/.test(name) ? name : 'a'}, this] }`, { minify: true, loader: 'ts', logLevel: 'silent' }).then(({ code }) => ({ name, secret, small: code }), () => null))
  }
  // Side by side: thousands one after the other ran out of time on a busy machine.
  for (const made of await Promise.all(smaller)) {
    if (!made) continue
    const { name, secret, small } = made
    // A name of the function's own is a letter in a small file: nothing is left to find there but a key by its shape.
    if (small.includes(name) && new RegExp(`${name}["'\`\\]]*(?:[:=.,|?]|!=|\\))`).test(small) && small.includes(secret) && !refused(small)) missed.push(small)
  }
  expect(missed.slice(0, 20)).toEqual([])
})

test('a seed phrase, the bytes of a key, a list of settings, a command, a page in a page and a key by its own shape are found', () => {
  const phrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident', bytes = '174,47,154,16,202,193,206,113,199,190,53,133,169,175,31,56,222,53,138,189'
  for (const code of [`const mnemonic = '${phrase}'`, `const seedPhrase = "${phrase}"`, `const seed = '${phrase}'.split(' ')`, `const mnemonic = [${phrase.split(' ').map((word) => `'${word}'`)}]`, `const secretKey = Uint8Array.from([${bytes}])`, `const wallet = { privateKey: [${bytes}] }`,
    'const env = "PORT=80\\nDB_PASSWORD=hunter2x9\\n"', 'const env = `API_KEY=Zx81kQ9fLmN2`', 'run("curl -u me:hunter2x9 https://x.y")', 'run("login --password hunter2x9")', 'const body = \'{"password":"hunter2x9"}\'', 'const html = `<input type="password" value="hunter2x9">`', "const code = 'const apiKey = \"Zx81kQ9fLmN2\"'",
    'fetch("https://x.y/z?api_key=Zx81kQ9fLmN2")', `const a = "${shaped}"`, `// ${shaped}`, 'const h = { Authorization: "Bearer Zx81kQ9fLmN2pR7tabcd" }', 'transport({ auth: { user: "me", pass: "hunter2x9" } })', 'seed = "correct horse battery"', '// DB_PASSWORD=hunter2', 'const secretKey = [174, 47, 154, 16, 202, 9, 77, 31]', 'storage.setItem("token","Ko9npyaHni")', 'x.token="vLhrGbtNRAhemWz"', '// if(e.password==="hunter2x")go()', 'const url = "postgres://me:hunter2x9@db.x/y"'])
    expect(refused(code), code).toBe(true)
  expect(refused('{"name":"x","apiKey":"Zx81kQ9fLmN2"}', ' type="application/json"')).toBe(true)
  // What stands outside the code is read as before.
  for (const html of ['<p>Password: hunter2x9</p>', '<div data-api-key="Zx81kQ9fLmN2"></div>', '<input type="password" value="hunter2x9">', '<button onclick="login(\'me\', password = \'hunter2x9\')">In</button>', '<script type="text/template">Password: hunter2x9</script>', '<!-- password: hunter2x9 -->']) expect(pageSecrets(html), html).not.toEqual([])
})

test('a wallet whose words speak of a key, one written word by word, and a row of a name and its value are found', () => {
  const phrase = 'abandon ability able about above absent absorb monkey token abuse key accident'
  for (const code of [`const mnemonic = "${phrase}"`, `const seed = "${phrase}"`, `const seedWords = [${phrase.split(' ').map((word) => `"${word}"`)}]`, 'rows = [{ name: "DB_PASSWORD", value: "hunter2x9" }]', 'rows = [{ name: "DB_PASSWORD", on: true, value: "letmein" }]', 'rows = [{ key: "password", value: "hunter2x9" }]']) expect(refused(code), code).toBe(true)
  for (const code of ['const seeds = ["apple", "pear", "plum"]', 'rows = [{ name: "password", value: "Kennwort" }, { name: "x", value: "hunter2x9" }]', 'rows = [{ name: "password", type: "text" }, { value: "hunter2x9" }]', 'const seedText = "your seed phrase"']) expect(names(page(code)), code).toEqual([])
})

test('code that only has the names is no secret: what a 3D engine, a chart, a parser and a form write', () => {
  for (const code of ['this.mapPass=null', 'defines.HORIZONTAL_PASS=""', 'e.cacheKey=t.key+"_"+n', 'cacheKey="basic"', 'const track={keys:[{time:0,value:[0,0,0]}],seed:1337}', 'seed:for(;;){break seed}', 'x={seed:Math.random(),noiseSeed:12.9898}', 'defines.VERTICAL_PASS=!0,this.copyPass=new Pass("tDiffuse")', 'const customProgramCacheKey=()=>"standard,phong"',
    'keys:["position","normal","uv"]'.replace('keys', 'const o={keys') + '}', 'const secondaryKey="ArrowUp-2"', 'if(e.key==="Enter"||e.key==="F12")go()', 'switch(t){case"token":return"x";case e.PASSWORD:return"text"}', 'const types={password:!0,email:!0}', '<input type="password">'.replace(/.+/, 'h("input",{type:"password",placeholder:"Enter your password"})'),
    'const rules=[{token:"constant.numeric.integer.base-20",regex:/\\d/},{token:["paren.lparen","text.xml"]}]', 'const tokenType="access_token",tokenPostfix=".html"', 'errors={INVALID_PASSWORD:"The password is invalid or the user has none.",WEAK_PASSWORD:"weak-password"}', 'const token=lexer.next(),key=`${a}:${b}`,apiKey=process.env.API_KEY', 'const password=form.password.value', 'const token=null,secret=void 0,apiKey=""',
    'const shader=`uniform float seed;\nvoid main(){ float key = mod(dbg_vPass, 2.5); vec2 noiseSeed = vUv * 12.9898; }`', '/** @param {string} key - The key of the texture.\n * @param {string} password the password: a string */', 'const alphabet="abcdefghijklmnopqrstuvwxyz0123456789",key=alphabet[3]', 'const seed=[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16]', 'const API_KEY="YOUR_API_KEY"', 'const VALIDATOR_KEY=new PublicKey("Va1idator1nfo111111111111111111111111111111")', 'throw new Error("File is password-protected: ECMA-376 Extensible")', 'const password={type:"string",label:"Your word",hint:"At least 8"}',
  ]) expect(names(page(code)), code).toEqual([])
  for (const html of ['<button data-key="email_alerts">Mail</button>', '<label data-token="price">Price</label>', '<script type="x-shader/x-vertex">float seed = fract(a * 43758.5453);</script>', '<style>:root{--key-2:#36363b}</style>']) expect(pageSecrets(html), html).toEqual([])
})

test('real libraries, whole and made small, are published in a page', () => {
  const root = path.resolve(import.meta.dirname, '../node_modules'), files: string[] = []
  const walk = (dir: string, depth = 0) => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { const file = path.join(dir, entry.name); if (entry.isDirectory()) { if (depth < 4 && entry.name !== 'node_modules') walk(file, depth + 1) } else if (/\.m?js$|\.cjs$/.test(entry.name) && fs.statSync(file).size > 20_000) files.push(file) } }
  for (const name of ['react', 'react-dom', '@xterm/xterm', 'pdfjs-dist/build']) walk(fs.realpathSync(path.join(root, name)))
  expect(files.length).toBeGreaterThan(8)
  for (const file of files) {
    const code = fs.readFileSync(file, 'utf8')
    expect(names(page(code)), path.basename(file)).toEqual([])
    // With a key in the middle of it, it is refused, and the place is right.
    const cut = code.indexOf('\n', code.length / 2)
    if (cut > 0 && /;\s*$/.test(code.slice(cut - 2, cut))) expect(names(page(`${code.slice(0, cut)}\nconst apiKey = "Zx81kQ9fLmN2";${code.slice(cut)}`)), path.basename(file)).toEqual(['apiKey'])
  }
  const small = transformSync(fs.readFileSync(path.join(fs.realpathSync(path.join(root, 'react-dom')), 'cjs/react-dom-client.production.js'), 'utf8'), { minify: true }).code
  expect(names(page(small))).toEqual([])
  expect(names(page(`${small};window.opts={apiKey:"Zx81kQ9fLmN2"}`))).toEqual(['apiKey'])
})

test('each place is told by where it stands and the name beside it, never by the value', () => {
  const html = page('const a = 1\nconst apiKey = "Zx81kQ9fLmN2"\nconst b = { password: "hunter2x9" }') + '<p>Token: Zx81kQ9fLmN2</p>\n<p>x</p>\n<p>' + shaped + '</p>\n'
  const found = pageSecrets(html).map(({ at, name }) => [html.slice(0, at).split('\n').length, name])
  expect(found).toEqual([[5, 'apiKey'], [6, 'password'], [9, 'Token'], [11, '']])
  const notes = '# Notes\n\nPassword: hunter2x9\n\nNothing\nAPI_KEY=Zx81kQ9fLmN2\n'
  expect(textSecrets(notes).map(({ at, name }) => [notes.slice(0, at).split('\n').length, name])).toEqual([[3, 'Password'], [6, 'API_KEY']])
})

test('a long page is read in a time that grows with its size, whatever stands in it', () => {
  // The work of this thread, not the clock: on a busy machine the clock tells of the machine. The better of two.
  const time = (code: string) => Math.min(...[1, 2].map(() => { const start = process.threadCpuUsage(); pageSecrets(page(code)); return process.threadCpuUsage(start).user / 1000 }))
  for (const unit of ['a=/[', '"\\"', "'", '`${', 'key=(', '/*', '//x', '<script', 'token="', '{[(', '}])', 'password:', "apiKey='a',", 'a?b:c?', '\\', '/a/', '<a b="'])
    {
      const measure = () => { const small = Math.max(10, time(unit.repeat(100_000 / unit.length))), large = time(unit.repeat(400_000 / unit.length)); return { small, large } }
      // Four times the page: a time that grows with the square is sixteen, every time it is measured; a busy machine is not.
      let it = measure()
      for (let again = 0; again < 3 && it.large / it.small >= 9; again++) it = measure()
      expect(it.large / it.small, `${unit}: ${it.small.toFixed(0)} to ${it.large.toFixed(0)} ms`).toBeLessThan(9)
    }
}, 120_000)
