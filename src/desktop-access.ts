import { randomBytes } from 'node:crypto'
import { callbacks, providerFor, type Settings } from './settings.ts'
import type { Access } from './access.ts'

export interface UpdateService {
  status(): object
  action(input: Record<string, unknown>): Promise<object>
}

const nonce = () => randomBytes(32).toString('hex')

/** Only the embedded window gets a dashboard session. The system browser receives an OAuth cookie only. */
export function desktopAccess(settings: Settings, open: (url: string) => Promise<void>, updates?: UpdateService) {
  const launch = nonce()
  const session = nonce()
  let launched = false
  let pending: { link: string, url: string, browser: string, expires: number } | undefined
  let result = ''

  async function login(role: unknown) {
    const { url, browser } = settings.begin(role)
    const origin = new URL(callbacks[providerFor(role)]).origin
    const link = origin + '/auth/start?ticket=' + nonce()
    pending = { link, url, browser, expires: Date.now() + 60000 }
    result = 'waiting'
    try { await open(link) }
    catch {
      pending = undefined
      settings.attempt = undefined
      result = 'failed'
      throw new Error('Could not open your default browser. Check your browser settings and try again.')
    }
    return { waiting: true }
  }

  const authorize: Access = async (req, res) => {
    const path = req.url ?? ''
    const host = req.headers.host
    if (host === '127.0.0.1:8787') {
      if (!launched && req.method === 'GET' && path === '/' && req.headers['x-floppy-launch'] === launch) {
        launched = true
        res.setHeader('Set-Cookie', 'floppy_window=' + session + '; Path=/; HttpOnly; SameSite=Strict')
        return true
      }
      if (req.headers.cookie?.split(/; */).includes('floppy_window=' + session)) return true
    }
    if (req.method === 'GET' && pending && pending.expires > Date.now() &&
      pending.link === 'http://' + host + path && settings.attempt?.browser === pending.browser) {
      const { url, browser } = pending
      pending = undefined
      res.writeHead(303, { Location: url,
        'Set-Cookie': 'floppy_oauth=' + browser + '; Path=/auth/; HttpOnly; SameSite=Lax; Max-Age=600' }).end()
      return false
    }
    const match = /^\/auth\/(twitch|spotify|youtube)\/callback(?:\?|$)/.exec(path)
    if (req.method === 'GET' && match) {
      const provider = providerFor(match[1])
      const target = new URL(callbacks[provider])
      if (host === target.host) {
        const browser = req.headers.cookie?.match(/(?:^|; *)floppy_oauth=([a-f0-9]{64})(?:;|$)/)?.[1]
        const outcome = await settings.finish(provider, new URL(path, target).searchParams, browser)
        if (outcome !== 'expired') result = outcome
        res.writeHead(303, { Location: '/auth/done',
          'Set-Cookie': 'floppy_oauth=; Path=/auth/; HttpOnly; SameSite=Lax; Max-Age=0' }).end()
        return false
      }
    }
    if (req.method === 'GET' && path === '/auth/done') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
        .end('Return to Floppy Bot to check your sign-in. You can close this tab.')
      return false
    }
    res.writeHead(403).end()
    return false
  }

  function status() {
    if (result === 'waiting' && !settings.connecting &&
      (!settings.attempt || settings.attempt.expires <= Date.now() || (pending && pending.expires <= Date.now()))) return 'expired'
    return result
  }
  return { launch, authorize, login, status, open, updates }
}
export type DesktopAccess = ReturnType<typeof desktopAccess>
