// Services on the hub's computer that machines use through the hub, with their own bot login:
// /hub/shared/<name>/<path>. A semi-trusted machine reaches only the hub's port, so a service it
// may use (machine-trust.ts mayUseService) comes this way, never on a port of its own. Each kind
// passes a fixed list of requests; the machine's login stays here.
//
//   machine ─Bearer or Bot login─▶ /hub/shared/whisper/audio/transcriptions ─▶ <url>/audio/transcriptions

import type http from 'node:http'
import { HttpError } from './auth.ts'
import type { SharedService } from './config.ts'
import type { Hub } from './hub.ts'
import { readBody } from './http.ts'
import { mayUseService } from './machine-trust.ts'

// A voice note of several minutes, as the OpenAI API takes it.
const BODY_LIMIT = 25 * 1024 * 1024
const ANSWER_MS = 5 * 60_000

// The requests each kind passes: the OpenAI speech-to-text API, without model downloads or speech.
const PASSES: Record<SharedService['kind'], ReadonlyArray<{ method: string; path: string }>> = {
  whisper: [
    { method: 'GET', path: 'models' },
    { method: 'POST', path: 'audio/transcriptions' },
  ],
}

export async function handleShared(hub: Hub, req: http.IncomingMessage, res: http.ServerResponse, pathname: string): Promise<void> {
  // OpenAI clients send the key as Bearer; Kimaki's hub calls send Bot.
  const machine = hub.botMachine((req.headers.authorization ?? '').replace(/^Bearer\s+/i, 'Bot '))
  if (!machine) throw new HttpError(401, 'Bot token required')
  const match = /^\/hub\/shared\/([a-z0-9-]{1,32})\/(.+)$/.exec(pathname)
  const config = hub.options.config
  const service = match && config.sharedServices && Object.hasOwn(config.sharedServices, match[1]!) ? config.sharedServices[match[1]!]! : null
  const pass = service && PASSES[service.kind]?.find((p) => p.method === req.method && p.path === match![2])
  if (!service || !pass) throw new HttpError(404, 'Not found')
  if (!mayUseService(config, machine, match![1]!)) throw new HttpError(403, 'This machine may not use that service')
  const body = req.method === 'POST' ? await readBody(req, BODY_LIMIT) : undefined
  const type = req.headers['content-type']
  const answer = await fetch(`${service.url.replace(/\/+$/, '')}/${pass.path}`, {
    method: pass.method,
    headers: type ? { 'content-type': type } : {},
    ...(body && { body: new Uint8Array(body) }),
    signal: AbortSignal.timeout(ANSWER_MS),
  }).catch(() => null)
  if (!answer) throw new HttpError(502, `The ${match![1]} service does not answer`)
  const out = Buffer.from(await answer.arrayBuffer())
  res.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? 'application/octet-stream', 'content-length': out.length })
  res.end(out)
}
