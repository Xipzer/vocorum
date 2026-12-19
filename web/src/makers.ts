// A model's maker by its provider id or model id, and the maker as words: the rule the marks in
// providers.tsx are drawn by, kept apart from them so plain .ts code (plans.ts) can read it.

/** What a maker is told by: a thread's model (api.ts ThreadModel) or a provider's name. */
type Named = { id: string; provider?: string }

export type Maker = 'anthropic' | 'openai' | 'google' | 'xai' | 'mistral' | 'deepseek' | 'meta' | 'local' | 'router' | 'custom'

const BY_PROVIDER: Record<string, Maker> = {
  anthropic: 'anthropic', claude: 'anthropic',
  openai: 'openai', azure: 'openai',
  google: 'google', gemini: 'google', vertex: 'google',
  xai: 'xai', grok: 'xai',
  mistral: 'mistral',
  deepseek: 'deepseek',
  meta: 'meta', llama: 'meta',
}
const ROUTERS = new Set(['openrouter', 'together', 'groq', 'fireworks'])

/** Who made a model: by its provider id, else by its model id; a machine's own server is local. */
export function makerOf(model: Named): Maker {
  const provider = model.provider?.toLowerCase() ?? ''
  if (BY_PROVIDER[provider]) return BY_PROVIDER[provider]
  if (ROUTERS.has(provider)) return 'router'
  const id = model.id.toLowerCase()
  if (/^claude\b|^claude-/.test(id)) return 'anthropic'
  if (/^(gpt|o\d|chatgpt|codex)\b|^(gpt|o\d)-/.test(id)) return 'openai'
  if (/^gemini|^gemma/.test(id)) return 'google'
  if (/^grok/.test(id)) return 'xai'
  if (/^(mistral|codestral|devstral|magistral)/.test(id)) return 'mistral'
  if (/^deepseek/.test(id)) return 'deepseek'
  if (/^local-/.test(id) || /^(llama|mac|ollama|lmstudio|vllm|local)\b/.test(provider)) return 'local'
  return 'custom'
}

const NAMES: Record<Maker, string> = { anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', xai: 'xAI', mistral: 'Mistral', deepseek: 'DeepSeek', meta: 'Meta', local: 'This machine', router: '', custom: '' }

/** The maker as words, for a screen reader and a title. */
export function makerName(model: Named) {
  const maker = makerOf(model)
  return NAMES[maker] && maker !== 'local' ? NAMES[maker] : (model.provider ?? NAMES[maker])
}
