import { createReward } from './rewards.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readJson } from './access.ts'
import type { DesktopAccess } from './desktop-access.ts'
import { callbacks, providerFor, type Settings } from './settings.ts'

/** Handle authenticated setup requests. A redirect never reflects authorization codes or provider errors. */
export async function setupApi(req: IncomingMessage, res: ServerResponse, settings: Settings, desktop?: DesktopAccess) {
  const path = req.url ?? ''
  const match = /^\/auth\/(twitch|spotify|youtube)\/callback(?:\?|$)/.exec(path)
  if (!desktop && match && req.method === 'GET') {
    const provider = providerFor(match[1])
    const target = new URL(callbacks[provider])
    if (req.headers.host !== target.host) return res.writeHead(403).end()
    const browser = req.headers.cookie?.match(/(?:^|; *)floppy_oauth=([a-f0-9]{64})(?:;|$)/)?.[1]
    const result = await settings.finish(provider, new URL(path, target).searchParams, browser)
    res.writeHead(303, { Location: '/#settings/' + result,
      'Set-Cookie': 'floppy_oauth=; Path=/auth/; HttpOnly; SameSite=Lax; Max-Age=0' }).end()
    return
  }
  res.setHeader('Content-Type', 'application/json')
  const status = () => JSON.stringify({ ...settings.status(), desktop: Boolean(desktop), updates: desktop?.updates?.status(), loginResult: desktop?.status() })
  if (req.method === 'GET' && path === '/api/setup') return res.end(status())
  if (req.method !== 'POST' || req.headers.origin !== 'http://' + req.headers.host ||
    req.headers['content-type'] !== 'application/json') return res.writeHead(403).end()
  const input = await readJson(req)
  if (!input) return res.writeHead(400).end('{}')
  try {
    if (path === '/api/setup/updates' && desktop?.updates) {
      return res.end(JSON.stringify(await desktop.updates.action(input)))
    }
    if (path === '/api/setup/apple') {
      const url = await settings.apple.begin(input.team, input.kid, input.pem, !desktop && process.env.IN_CONTAINER === 'true',
        () => settings.onChange(true))
      if (!desktop) return res.end(JSON.stringify({ url }))
      try { await desktop.open(url) }
      catch {
        settings.apple.cancel?.()
        throw new Error('Unable to open the browser for Apple Music.')
      }
      return res.end(JSON.stringify({ waiting: true }))
    }
    if (path === '/api/setup/login') {
      if (desktop) return res.end(JSON.stringify(await desktop.login(input.role)))
      const target = new URL(callbacks[providerFor(input.role)])
      if (req.headers.host !== target.host) throw new Error('Open the dashboard at ' + target.origin + ' to sign in.')
      const { url, browser } = settings.begin(input.role)
      res.setHeader('Set-Cookie', 'floppy_oauth=' + browser + '; Path=/auth/; HttpOnly; SameSite=Lax; Max-Age=600')
      return res.end(JSON.stringify({ url }))
    }
    if (path === '/api/setup/app') settings.configure(input.provider, input.client, input.secret)
    else if (path === '/api/setup/preferences') settings.update(input)
    else if (path === '/api/setup/create-reward') {
      const channel = settings.broadcaster
      if (settings.preview || !channel || !settings.preferences.rewards || input.confirmChannel !== channel.identity.login ||
        !channel.identity.scopes.includes('channel:manage:redemptions')) throw new Error('Connect a live channel with rewards enabled.')
      await createReward(channel.account, channel.identity.user_id, input.title, input.cost, input.song === true)
      settings.onChange(true)
    } else if (path === '/api/setup/obs') await settings.integrations.connect(input.address, input.password)
    else if (path === '/api/setup/targets') return res.end(JSON.stringify(await settings.integrations.choices(input.kind, input.scene)))
    else if (path === '/api/setup/remove') settings.integrations.remove(input.reward)
    else if (path === '/api/setup/action') {
      const choices = await settings.choices('actions')
      const reward = choices.find((item: { value: string }) => item.value === input.reward)
      if (!reward) throw new Error('Choose a custom reward that is not used for songs.')
      settings.integrations.set(reward.value, reward.label, input)
    } else if (path === '/api/setup/choices') return res.end(JSON.stringify(await settings.choices(input.kind)))
    else return res.writeHead(404).end('{}')
    res.end(status())
  } catch (error) {
    res.writeHead(400).end(JSON.stringify({ error: error instanceof Error && !(error instanceof SyntaxError)
      ? error.message : 'Check your settings and try again.' }))
  }
}
