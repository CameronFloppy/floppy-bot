import type { IncomingMessage, ServerResponse } from 'node:http'
import { callbacks, type Settings } from './settings.ts'

/** Handle authenticated setup requests. A redirect never reflects authorization codes or provider errors. */
export async function setupApi(req: IncomingMessage, res: ServerResponse, settings: Settings) {
  const path = req.url ?? ''
  const match = /^\/auth\/(twitch|spotify)\/callback(?:\?|$)/.exec(path)
  if (match && req.method === 'GET') {
    const provider = match[1] === 'spotify' ? 'spotify' : 'twitch'
    const target = new URL(callbacks[provider])
    if (req.headers.host !== target.host) return res.writeHead(403).end()
    const browser = req.headers.cookie?.match(/(?:^|; *)floppy_oauth=([a-f0-9]{64})(?:;|$)/)?.[1]
    const result = await settings.finish(provider, new URL(path, target).searchParams, browser)
    res.writeHead(303, { Location: '/#settings/' + result,
      'Set-Cookie': 'floppy_oauth=; Path=/auth/; HttpOnly; SameSite=Lax; Max-Age=0' }).end()
    return
  }
  res.setHeader('Content-Type', 'application/json')
  if (req.method === 'GET' && path === '/api/setup') return res.end(JSON.stringify(settings.status()))
  if (req.method !== 'POST' || req.headers.origin !== 'http://' + req.headers.host ||
    req.headers['content-type'] !== 'application/json') return res.writeHead(403).end()
  let body = ''
  req.setEncoding('utf8')
  for await (const chunk of req) {
    body += chunk
    if (body.length > 4096) return res.writeHead(413).end()
  }
  let input
  try { input = JSON.parse(body) } catch { return res.writeHead(400).end('{}') }
  try {
    if (path === '/api/setup/login') {
      const target = new URL(input.role === 'spotify' ? callbacks.spotify : callbacks.twitch)
      if (req.headers.host !== target.host) throw new Error('Open the dashboard at ' + target.origin + ' to sign in.')
      const { url, browser } = settings.begin(input.role)
      res.setHeader('Set-Cookie', 'floppy_oauth=' + browser + '; Path=/auth/; HttpOnly; SameSite=Lax; Max-Age=600')
      return res.end(JSON.stringify({ url }))
    }
    if (path === '/api/setup/app') settings.configure(input.provider, input.client, input.secret)
    else if (path === '/api/setup/preferences') settings.update(input)
    else if (path === '/api/setup/choices') return res.end(JSON.stringify(await settings.choices(input.kind)))
    else return res.writeHead(404).end('{}')
    res.end(JSON.stringify(settings.status()))
  } catch (error) {
    res.writeHead(400).end(JSON.stringify({ error: error instanceof Error && !(error instanceof SyntaxError)
      ? error.message : 'Check your settings and try again.' }))
  }
}
