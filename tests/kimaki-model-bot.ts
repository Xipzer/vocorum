// The demo bot answering /model as Kimaki does (options model, variant, scope with autocomplete,
// and its receipt), and a few session threads that ran on known models. For the thread list's
// model menu, hover card and bulk change tests and stills.

import type { TextChannel, ThreadChannel } from 'discord.js'
import type { startDemoBot } from './demo-bot.ts'

type Demo = Awaited<ReturnType<typeof startDemoBot>>

export const MODELS = [
  { value: 'anthropic/claude-fable-5-2', name: 'Anthropic · Claude Fable 5.2', label: 'Claude Fable 5.2', levels: ['low', 'medium', 'high', 'max'] },
  { value: 'anthropic/claude-opus-5-5', name: 'Anthropic · Claude Opus 5.5', label: 'Claude Opus 5.5', levels: ['low', 'medium', 'high', 'max'] },
  { value: 'google/gemini-4-pro', name: 'Google · Gemini 4 Pro', label: 'Gemini 4 Pro', levels: ['low', 'high'] },
  { value: 'openai/gpt-6.2-astra', name: 'OpenAI · GPT-6.2 Astra', label: 'GPT-6.2 Astra', levels: ['low', 'medium', 'high'] },
  { value: 'gpu-box/local-fast', name: 'gpu-box · local-fast', label: 'local-fast', levels: [] },
]

export type ModelCall = { channelId: string; model: string | null; variant: string | null; scope: string | null }

export async function kimakiModel(demo: Demo, currentModel?: (thread: string) => string | undefined) {
  const guild = demo.kimaki.guild
  const kept = [...(await guild.commands.fetch()).values()].filter((c) => c.name !== 'model').map((c) => ({ name: c.name, description: c.description, options: c.options as never }))
  await guild.commands.set([
    ...kept,
    {
      name: 'model',
      description: 'Set the model for this session, channel or all channels',
      options: [
        { name: 'model', description: 'Model', type: 3, autocomplete: true },
        { name: 'variant', description: 'Thinking level, or none', type: 3, autocomplete: true },
        { name: 'scope', description: 'Where it applies', type: 3, choices: [{ name: 'This session', value: 'session' }, { name: 'This channel', value: 'channel' }, { name: 'All channels', value: 'global' }] },
      ],
    },
  ])
  const calls: ModelCall[] = []
  demo.bot.removeAllListeners('interactionCreate')
  demo.bot.on('interactionCreate', async (i) => {
    if (i.isAutocomplete() && i.commandName === 'model') {
      const focused = i.options.getFocused(true)
      const typed = String(focused.value).toLowerCase()
      if (typed === ':current:' && guild.channels.cache.get(i.channelId)?.name === 'Restored model') {
        const selected = { name: 'subq-savant-1.4', value: 'subq/subq-savant-1.4', currentEffort: 'max' }
        return void await i.respond([selected])
      }
      if (focused.name === 'model' && typed === 'route-demo') {
        const offers = [
          { name: 'OpenAI · By key', value: 'openai/by-key', access: 'api', released: Date.UTC(2026, 11, 12) },
          { name: 'OpenAI · Older', value: 'openai/older', access: 'plan', released: Date.UTC(2026, 10, 1) },
          { name: 'OpenAI · Newer', value: 'openai/newer', access: 'plan', released: Date.UTC(2026, 11, 1) },
        ]
        return void await i.respond(offers)
      }
      if (focused.name === 'model') return void (await i.respond(MODELS.filter((m) => m.name.toLowerCase().includes(typed) || m.value.includes(typed)).map((m) => ({ name: m.name, value: m.value }))).catch(() => {}))
      // Reasoning alone uses the session's model, even when its provider was
      // omitted from the public switch line. A sibling's model is not a default.
      const route = i.options.getString('model') ?? currentModel?.(i.channelId)
      const model = MODELS.find((m) => m.value === route)
      return void (await i.respond(model ? [{ name: 'None (default)', value: 'none' }, ...model.levels.map((l) => ({ name: l, value: l }))] : []).catch(() => {}))
    }
    if (i.isChatInputCommand() && i.commandName === 'model') {
      const call = { channelId: i.channelId, model: i.options.getString('model'), variant: i.options.getString('variant'), scope: i.options.getString('scope') }
      calls.push(call)
      const model = MODELS.find((m) => m.value === call.model) ?? MODELS[1]!
      const level = call.variant && call.variant !== 'none' ? call.variant : null
      const [provider, id] = model.value.split('/')
      await i.reply({ content: `Model set for this session:\n**${model.name.split(' · ')[0]}** / **${id}**${level ? ` (${level})` : ''}\n\`${provider}/${id}${level ? ` (${level})` : ''}\`\nApplies from the next step.` })
      await (i.channel as TextChannel | null)?.send(`-# Switched model to ${model.label}${level ? ` (${level})` : ''}`).catch(() => {})
    }
  })
  return calls
}

/** Session threads in #kimaki that ran on these models, as Kimaki's lines say. */
export async function seedThreads(demo: Demo, list: Array<{ name: string; model: string; level?: string; agent?: string }>) {
  const threads: ThreadChannel[] = []
  for (const t of list) {
    const thread = await demo.kimaki.threads.create({ name: t.name })
    await thread.send(`-# *using ${t.model}${t.level ? ` ${t.level}` : ''} ⋅ ${t.agent ?? 'build'}*`)
    await thread.send('Done.')
    await thread.send(`-# *main ⋅ 1m 12s ⋅ 14% ⋅ ${t.model.split('/')[1]}${t.level ? `#${t.level}` : ''}*`)
    threads.push(thread)
  }
  return threads
}
