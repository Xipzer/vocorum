// A variable name that holds a secret: TOKEN, SECRET, PASSWORD, MNEMONIC or PRIVATE anywhere
// in it, or a short word as a whole part between underscores or the ends: KEY(S), PASS,
// PASSWD(S), PASSPHRASE, PASSCODE, PWD, SEED(S) (API_KEYS, DB_PASSWD, KEY_ID; not KEYBOARD,
// PASSES or MONKEY). Uppercase; add the i flag to ignore case.
// The rest of a name is at most 64 characters on each side of the word, so a long run of name
// characters with no `=` after it costs a fixed amount and not its length squared.
const NAME_PART = '[A-Z0-9_]{0,64}'
const SHORT_SECRET = '(?:KEYS?|PASS(?:WD|WDS|PHRASE|CODE)?|PWD|SEEDS?)'
export const SECRET_NAME = `(?:${NAME_PART}(?:TOKEN|SECRET|PASSWORD|MNEMONIC|PRIVATE)${NAME_PART}|(?:${NAME_PART}_)?${SHORT_SECRET}(?:_${NAME_PART})?)`
// An uppercase NAME=value with a value of 8 or more characters, by the rule above.
export const NAMED_SECRET = new RegExp(`^(?=[A-Z])${SECRET_NAME}\\s*=\\s*\\S{8,}`, 'gm')

// Secrets people and agents pasted into chats. High-confidence kinds only for
// the rotate list; values are only ever shown masked.
export const SECRET_PATTERNS: Record<string, RegExp> = {
  discord_token: /[MNO][A-Za-z\d_-]{23,25}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,40}/g,
  openai_or_anthropic_key: /sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}/g,
  github_token: /gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}/g,
  aws_key: /AKIA[0-9A-Z]{16}/g,
  google_key: /AIza[0-9A-Za-z_-]{35}/g,
  slack_token: /xox[baprs]-[A-Za-z0-9-]{10,}/g,
  telegram_bot_token: /\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b/g,
  private_key_block: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  // Only the first eyJ of an unbroken run can start a token (a later one would end at the same
  // dot), so the look-behind skips the others: without it a long run is read again from every
  // eyJ in it. It matches exactly what the pattern matches without it.
  jwt: /(?<!eyJ[A-Za-z0-9_-]*?)eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  // The rotate list never loses a name it flagged before: any name containing KEY, PASS or
  // SEED (so MONKEY too) as well as every name above.
  env_secret: new RegExp(`^(?:[A-Z]${NAME_PART}(?:KEY|PASS|SEED)${NAME_PART}|(?=[A-Z])${SECRET_NAME})\\s*=\\s*\\S{8,}`, 'gm'),
}

// Only transform display copies. Cutting the input or highlighting matches
// first could split a value into fragments that are no longer recognisable.
const displayPatterns = Object.values(SECRET_PATTERNS)
export function displayText(text: string): string {
  for (const pattern of displayPatterns) text = text.replace(pattern, '••••••')
  return text
}
