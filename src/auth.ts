import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline/promises'

type Provider = 'twitch' | 'spotify' | 'youtube'
type Token = { access_token: string, refresh_token: string, expires: number, authorizedAt?: number }
export type Identity = { user_id: string, login: string, scopes: string[], client_id: string }

const twitchScopes = ['user:read:chat', 'user:write:chat']


/** Require configured values without including their contents in errors. */
export function setting(name: string) {
  const value = process.env[name]?.trim()
  if (!value) throw new Error('Set ' + name)
  return value
}

/** Limit external calls and report only the service and HTTP status. */
export async function request(url: string, init: RequestInit = {}) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(10000) })
  if (!response.ok) throw new HttpError(new URL(url).hostname, response.status)
  const text = await response.text()
  return text ? JSON.parse(text) : undefined
}

export class HttpError extends Error {
  status: number
  constructor(service: string, status: number) {
    super(service + ' HTTP ' + status)
    this.status = status
  }
}

/** Exchange codes and rotate tokens for one provider, sharing concurrent refreshes. */
export class Account {
  provider: Provider
  client: string
  secret: string
  endpoint: string
  file: string
  scopes: string[]
  token?: Token
  refreshing?: Promise<Token>

  retired = false

  constructor(provider: Provider, app?: { client: string, secret: string }, directory = 'data', chatOnly = false, rewards = false) {
    this.provider = provider
    this.client = app?.client ?? setting(provider.toUpperCase() + '_CLIENT_ID')
    this.secret = app?.secret ?? setting(provider.toUpperCase() + '_CLIENT_SECRET')
    this.endpoint = provider === 'youtube' ? 'https://accounts.google.com/o/oauth2/v2/auth' :
      provider === 'twitch' ? 'https://id.twitch.tv/oauth2' : 'https://accounts.spotify.com'
    this.scopes = provider === 'youtube' ? ['https://www.googleapis.com/auth/youtube.force-ssl'] :
      provider === 'twitch' ? (rewards && !chatOnly ? [...twitchScopes, 'channel:manage:redemptions'] : twitchScopes) : ['user-read-playback-state', 'user-modify-playback-state']
    this.file = directory + '/' + provider + (chatOnly ? '-bot' : '') + '.json'
    mkdirSync(directory, { recursive: true, mode: 0o700 })
  }

  /** Authorize from a separate desktop browser without a public callback server. */
  async authorize() {
    const redirect = this.provider === 'twitch' ? 'http://localhost:17563/callback' : 'http://127.0.0.1:17563/callback'
    const state = randomBytes(24).toString('hex')
    const params = new URLSearchParams({ client_id: this.client, redirect_uri: redirect,
      scope: this.scopes.join(' '), response_type: 'code', state })
    console.log('Open in a browser, approve access, then copy the entire failed redirect URL.\n' +
      this.endpoint + '/authorize?' + params)
    const reader = createInterface({ input: process.stdin, terminal: process.stdin.isTTY })
    console.log('Paste redirect URL here and press Enter (input hidden on TTY).')
    let input: string
    try {
      input = await reader.question('')
    } finally {
      reader.close()
    }
    const url = URL.parse(input.trim())
    const code = url?.searchParams.get('code')
    if (!url || url.origin + url.pathname !== redirect || url.searchParams.get('state') !== state || !code) {
      throw new Error('Invalid or denied redirect. Restart authorization.')
    }
    await this.exchange({ grant_type: 'authorization_code', code, redirect_uri: redirect })
    console.log('Saved ' + this.provider + ' credentials.')
  }

  /** Obtain a candidate token without changing the saved account. */
  async requestToken(fields: Record<string, string>): Promise<Token> {
    const headers = new Headers()
    const body = new URLSearchParams(fields)
    if (this.provider !== 'spotify') {
      body.set('client_id', this.client)
      body.set('client_secret', this.secret)
    } else {
      headers.set('Authorization', 'Basic ' + Buffer.from(this.client + ':' + this.secret).toString('base64'))
    }
    const url = this.provider === 'youtube' ? 'https://oauth2.googleapis.com/token' :
      this.endpoint + (this.provider === 'spotify' ? '/api/token' : '/token')
    const result = await request(url,
      { method: 'POST', headers, body })
    const token = { access_token: result.access_token, refresh_token: result.refresh_token || fields.refresh_token,
      expires: Date.now() + result.expires_in * 1000,
      authorizedAt: fields.grant_type === 'authorization_code' ? Date.now() : this.token?.authorizedAt }
    if (!token.access_token || !token.refresh_token || !Number.isFinite(token.expires)) throw new Error('Invalid token response')
    return token
  }

  /** Refuse stale writes from a previous account after a browser sign-in. */
  save(token: Token) {
    if (this.retired) throw new Error('Account changed')
    writeFileSync(this.file + '.tmp', JSON.stringify(token), { mode: 0o600 })
    renameSync(this.file + '.tmp', this.file)
    this.token = token
  }

  /** Persist a newly granted or rotated token before using it. */
  async exchange(fields: Record<string, string>) {
    const token = await this.requestToken(fields)
    this.save(token)
    return token
  }

  /** Renew an expired or rejected token once, even under concurrent calls. */
  async access(rejected?: string) {
    if (this.retired) throw new Error('Account changed')
    if (!this.token) {
      try { this.token = JSON.parse(readFileSync(this.file, 'utf8')) as Token }
      catch { throw new Error('Run auth-' + this.provider + ' first') }
    }
    if (this.token.expires > Date.now() + (this.provider === 'spotify' ? 120000 : 0) && this.token.access_token !== rejected) return this.token.access_token
    this.refreshing ??= this.exchange({ grant_type: 'refresh_token', refresh_token: this.token.refresh_token })
      .finally(() => { this.refreshing = undefined })
    return (await this.refreshing).access_token
  }

  /** Only retry an explicit authentication rejection, never an uncertain write. */
  async api(path: string, method = 'GET', data?: object) {
    const twitch = this.provider === 'twitch'
    const url = (this.provider === 'youtube' ? 'https://www.googleapis.com/youtube/v3/' : twitch ? 'https://api.twitch.tv/helix/' : 'https://api.spotify.com/v1/') + path
    const send = (token: string) => {
      const headers = new Headers({ Authorization: 'Bearer ' + token })
      if (twitch) headers.set('Client-Id', this.client)
      if (data) headers.set('Content-Type', 'application/json')
      return request(url, { method, headers, body: JSON.stringify(data) })
    }
    const token = await this.access()
    try { return await send(token) }
    catch (error) {
      if (!(error instanceof HttpError && error.status === 401)) throw error
      return send(await this.access(token))
    }
  }

  /** Check Twitch identity and granted permissions at startup and hourly. */
  async validate(): Promise<Identity> {
    const token = await this.access()
    try { return await this.checkIdentity(token) }
    catch (error) {
      if (!(error instanceof HttpError && error.status === 401)) throw error
      return this.checkIdentity(await this.access(token))
    }
  }

  /** Verify Twitch issued the grant for this application and all required scopes. */
  async checkIdentity(token: string): Promise<Identity> {
    const identity: Identity = await request(this.endpoint + '/validate', { headers: { Authorization: 'OAuth ' + token } })
    if (identity.client_id !== this.client || !identity.user_id || !identity.login ||
      this.scopes.some(scope => !identity.scopes.includes(scope))) {
      throw new Error('Twitch permissions changed. Sign in again.')
    }
    return identity
  }
}
