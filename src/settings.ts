import { AppleMusic } from './apple.ts'
import { Integrations } from './integrations.ts'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { Account, HttpError, type Identity } from './auth.ts'

export const callbacks = {
  youtube: 'http://localhost:8787/auth/youtube/callback',
  twitch: 'http://localhost:8787/auth/twitch/callback',
  spotify: 'http://127.0.0.1:8787/auth/spotify/callback'
}
type Provider = keyof typeof callbacks
export function providerFor(role: unknown): Provider {
  return role === 'spotify' || role === 'youtube' ? role : 'twitch'
}

type Mode = 'off' | 'manual' | 'auto'
export type Preferences = {
  spotifyMode: Mode, appleMode: Mode, youtubeMode: Mode, amazonMode: 'off' | 'manual',
  playlist: string, youtubeList: string, defaultService: string,
  rewards: boolean, separateBot: boolean, explicit: boolean, device: string,
  songReward: string, songReplies: boolean, userCooldown: number, globalCooldown: number
}

/** Read legacy environment settings as defaults until the administrator saves preferences. */
function defaults(): Preferences {
  return {
    spotifyMode: 'auto', appleMode: 'off', youtubeMode: 'off', amazonMode: 'off',
    playlist: '', youtubeList: '', defaultService: 'spotify',
    rewards: process.env.REWARDS_ENABLED === 'true', separateBot: false,
    explicit: process.env.ALLOW_EXPLICIT === 'true', device: process.env.SPOTIFY_DEVICE_NAME?.trim() ?? '',
    songReward: process.env.SONG_REWARD_ID?.trim() ?? '', songReplies: false, userCooldown: 10, globalCooldown: 2
  }
}

/** Replace a private configuration file only after the new value is completely written. */
function savePrivate(path: string, data: object) {
  writeFileSync(path + '.tmp', JSON.stringify(data), { mode: 0o600 })
  renameSync(path + '.tmp', path)
}
type Role = 'broadcaster' | 'bot'
type Grant = { account: Account, identity: Identity }
type Attempt = { state: string, browser: string, expires: number, role: Role | 'spotify' | 'youtube' }
type App = { client: string, secret: string }

/** Prefer server configuration and fall back to the private setup file created by the dashboard. */
function application(provider: Provider, directory: string): App | undefined {
  const client = process.env[provider.toUpperCase() + '_CLIENT_ID']?.trim()
  const secret = process.env[provider.toUpperCase() + '_CLIENT_SECRET']?.trim()
  if (client && secret) return { client, secret }
  const file = directory + '/' + provider + '-app.json'
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'))
}

/** Manage interactive sign-in without exposing client secrets or user tokens to the dashboard. */
export class Settings {
  directory: string
  preview: boolean
  apps: Record<Provider, App | undefined>
  preferences: Preferences
  integrations: Integrations
  apple: AppleMusic
  spotify?: Account
  youtube?: Account
  broadcaster?: Grant
  bot?: Grant
  attempt?: Attempt
  connecting = false
  message = ''
  onChange: (force?: boolean) => void = () => {}

  constructor(preview: boolean, directory = 'data') {
    this.directory = directory
    this.integrations = new Integrations(directory)
    this.apple = new AppleMusic(directory)
    this.preview = preview
    this.apps = { youtube: application('youtube', directory), twitch: application('twitch', directory), spotify: application('spotify', directory) }
    const file = directory + '/settings.json'
    this.preferences = existsSync(file) ? { ...defaults(), ...JSON.parse(readFileSync(file, 'utf8')) } : defaults()
    if (!existsSync(file) && !this.preferences.songReward && !this.apps.spotify) this.preferences.spotifyMode = 'off'
  }

  /** Build separate clients so a chat login never replaces the broadcaster's permissions. */
  account(role: Role | 'spotify' | 'youtube') {
    const provider = providerFor(role)
    const app = this.apps[provider]
    if (!app) throw new Error('Configure the ' + provider + ' application first.')
    return new Account(provider, app, this.directory, role === 'bot', this.preferences.rewards)
  }

  problems = new Map<string, string>()
  retry = new Set<Role | 'spotify' | 'youtube'>()
  checking = false
  lastValidation = 0

  /** Restore stored sessions, retry temporary failures and renew Spotify before expiration. */
  async maintain(now = Date.now()) {
    if (this.checking) return
    this.checking = true
    const validate = now - this.lastValidation >= 55 * 60000
    if (validate) this.lastValidation = now
    try {
      for (const role of ['broadcaster', 'bot', 'spotify', 'youtube'] as const) {
        const previous = this[role]
        if (!this.apps[providerFor(role)]) continue
        if (!this.retry.has(role) && !(previous instanceof Account) &&
          (!validate || (!previous && this.problems.has(role)))) continue
        const account = previous instanceof Account ? previous : previous?.account ?? this.account(role)
        if (!previous && !existsSync(account.file)) continue
        try {
          if (role === 'spotify' || role === 'youtube') {
            await account.access()
            if (this[role] !== previous) continue
            this[role] = account
          } else {
            const identity = await account.validate()
            if (this[role] !== previous) continue
            this[role] = { account, identity }
          }
          this.retry.delete(role)
          this.problems.delete(role)
          if (!previous) this.onChange(true)
        } catch (error) {
          if (this[role] !== previous) continue
          const temporary = error instanceof HttpError ? error.status === 429 || error.status >= 500 :
            error instanceof TypeError || error instanceof DOMException
          if (temporary) {
            this.retry.add(role)
            this.problems.set(role, 'Temporary connection issue with ' + role + '. Retrying automatically.')
          } else {
            this.retry.delete(role)
            this.problems.set(role, 'Sign in again for ' + role + '.')
          }
          this[role] = undefined
          if (previous) this.onChange(true)
        }
      }
    } finally {
      this.checking = false
    }
  }

  /** Never silently send chat as the broadcaster if a previously selected bot lost access. */
  get chat() {
    return this.preferences.separateBot ? this.bot : this.broadcaster
  }

  /** Return only fields safe for rendering in an authenticated browser. */
  status() {
    return { appleRenewal: this.apple.grant?.expires, appleResult: this.apple.result,
      integrations: this.integrations.status(), firstRun: !existsSync(this.directory + '/twitch.json'),
      youtubeConfigured: Boolean(this.apps.youtube), youtube: Boolean(this.youtube),
      twitchConfigured: Boolean(this.apps.twitch), spotifyConfigured: Boolean(this.apps.spotify),
      spotify: Boolean(this.spotify), preview: this.preview, preferences: this.preferences,
      needsRewards: this.preferences.rewards && !this.broadcaster?.identity.scopes.includes('channel:manage:redemptions'),
      broadcaster: this.broadcaster?.identity.login, bot: this.bot?.identity.login,
      chat: this.chat?.identity.login, message: [...this.problems.values(), this.message].filter(Boolean).join(' '),
      spotifyRenewal: this.spotify?.token?.authorizedAt ? this.spotify.token.authorizedAt + 180 * 86400000 : undefined, callbacks }
  }

  /** Support first-run setup on a headless host without sending keys back to the browser. */
  configure(provider: Provider, client: unknown, secret: unknown) {
    if (provider !== 'spotify' && provider !== 'twitch' && provider !== 'youtube') throw new Error('Choose a provider.')
    if (this.connecting) throw new Error('Wait until sign-in completes.')
    if (process.env[provider.toUpperCase() + '_CLIENT_ID']?.trim() && process.env[provider.toUpperCase() + '_CLIENT_SECRET']?.trim()) {
      throw new Error('App credentials are managed by the server environment.')
    }
    if (this.apps[provider] && (provider === 'twitch' ? this.bot || this.broadcaster : this[provider])) {
      throw new Error('This app already has linked accounts.')
    }
    if (typeof client !== 'string' || typeof secret !== 'string' ||
      !/^[a-zA-Z0-9._-]{10,256}$/.test(client) || !/^[a-zA-Z0-9_-]{10,256}$/.test(secret)) {
      throw new Error('Enter the app client ID and secret from the developer console.')
    }
    const app = { client, secret }
    savePrivate(this.directory + '/' + provider + '-app.json', app)
    this.apps[provider] = app
    this.attempt = undefined
  }

  /** Validate all user-editable options and keep server-only values out of the settings file. */
  update(input: Partial<Preferences>) {
    const { rewards, separateBot, explicit, device, songReward, songReplies, userCooldown, globalCooldown,
      spotifyMode, appleMode, youtubeMode, amazonMode, playlist, youtubeList, defaultService } = { ...this.preferences, ...input }
    if (!['off', 'manual'].includes(amazonMode) || !['spotify', 'apple', 'youtube', 'amazon'].includes(defaultService) ||
      typeof youtubeList !== 'string' || !/^[a-zA-Z0-9_-]{0,180}$/.test(youtubeList) ||
      ![spotifyMode, appleMode, youtubeMode].every(mode => ['off', 'manual', 'auto'].includes(mode)) ||
      typeof playlist !== 'string' || !/^[a-zA-Z0-9._-]{0,180}$/.test(playlist)) throw new Error('Check music services and playlist.')
    if ([rewards, separateBot, explicit, songReplies].some(value => typeof value !== 'boolean') ||
      typeof device !== 'string' || device.length > 128 || typeof songReward !== 'string' ||
      !/^[a-zA-Z0-9-]{0,100}$/.test(songReward) ||
      !Number.isInteger(userCooldown) || userCooldown < 0 || userCooldown > 3600 ||
      !Number.isInteger(globalCooldown) || globalCooldown < 2 || globalCooldown > 3600) {
      throw new Error('Check device, reward ID and cooldown values.')
    }
    if (this.integrations.config.mappings.some(mapping => mapping.reward === songReward)) {
      throw new Error('Remove the integration for this reward before using it for songs.')
    }
    const settings = { spotifyMode, appleMode, youtubeMode, amazonMode, playlist, youtubeList, defaultService,
      rewards, separateBot, explicit, device: device.trim(), songReward, songReplies, userCooldown, globalCooldown }
    savePrivate(this.directory + '/settings.json', settings)
    this.preferences = settings
    this.onChange()
  }

  /** Supply only device names and eligible reward titles and IDs to the pickers. */
  async choices(kind: string) {
    if (kind === 'youtubeLists' && this.youtube) {
      const entries: { label: string, value: string }[] = []
      let token = ''
      do {
        const page = await this.youtube.api('playlists?part=snippet&mine=true&maxResults=50' +
          (token ? '&pageToken=' + encodeURIComponent(token) : ''))
        for (const list of page.items) entries.push({ label: list.snippet.title, value: list.id })
        token = page.nextPageToken
      } while (token)
      return entries
    }
    if (kind === 'playlists') return this.apple.playlists()
    if (kind === 'devices' && this.spotify) {
      const { devices } = await this.spotify.api('me/player/devices')
      return devices.map((d: { name: string, is_active: boolean }) =>
        ({ value: d.name, label: d.name + (d.is_active ? ' (active)' : '') }))
    }
    if (kind === 'actions' && this.broadcaster && this.preferences.rewards) {
      const { account, identity } = this.broadcaster
      const path = 'channel_points/custom_rewards?broadcaster_id=' + identity.user_id
      const [all, owned] = await Promise.all([account.api(path), account.api(path + '&only_manageable_rewards=true')])
      const ids = new Set(owned.data.map((r: { id: string }) => r.id))
      return all.data.filter((r: { id: string }) => r.id !== this.preferences.songReward)
        .map((r: { id: string, title: string, should_redemptions_skip_request_queue: boolean }) => ({
          value: r.id, label: r.title, queue: r.should_redemptions_skip_request_queue ? 'Skips queue' :
            ids.has(r.id) ? 'Auto-fulfill' : 'Resolve in Twitch'
        }))
    }
    if (kind === 'rewards' && this.broadcaster) {
      const { account, identity } = this.broadcaster
      const { data } = await account.api('channel_points/custom_rewards?only_manageable_rewards=true&broadcaster_id=' + identity.user_id)
      return data.filter((r: { is_user_input_required: boolean, should_redemptions_skip_request_queue: boolean }) =>
        r.is_user_input_required && !r.should_redemptions_skip_request_queue)
        .map((r: { id: string, title: string }) => ({ value: r.id, label: r.title }))
    }
    throw new Error('Connect the account first.')
  }

  /** Bind the short-lived OAuth state to the initiating browser and a fixed local callback. */
  begin(role: unknown) {
    if (role !== 'broadcaster' && role !== 'bot' && role !== 'spotify' && role !== 'youtube') throw new Error('Choose an account role.')
    if (this.connecting) throw new Error('A sign-in is already being completed.')
    const account = this.account(role)
    const state = randomBytes(32).toString('hex')
    const browser = randomBytes(32).toString('hex')
    this.attempt = { state, browser, role, expires: Date.now() + 600000 }
    const params = new URLSearchParams({ response_type: 'code', client_id: account.client, redirect_uri: callbacks[providerFor(role)],
      scope: account.scopes.join(' '), ...(role === 'youtube' ? { access_type: 'offline', prompt: 'consent' } : role === 'spotify' ? { show_dialog: 'true' } : { force_verify: 'true' }), state })
    return { url: account.endpoint + (role === 'youtube' ? '?' : '/authorize?') + params, browser }
  }

  /** Redeem a matching callback once. Preserve the last valid grant on cancellation or failure. */
  async finish(provider: Provider, params: URLSearchParams, browser?: string) {
    const attempt = this.attempt
    if (!attempt || providerFor(attempt.role) !== provider || attempt.expires <= Date.now() || attempt.state !== params.get('state') ||
      attempt.browser !== browser) return 'expired'
    this.attempt = undefined
    const code = params.get('code')
    if (!code || params.has('error')) return 'cancelled'
    this.connecting = true
    try {
      const account = this.account(attempt.role)
      const token = await account.requestToken({ grant_type: 'authorization_code', code, redirect_uri: callbacks[provider] })
      if (attempt.role === 'spotify' || attempt.role === 'youtube') {
        account.save(token)
        const previous = this[attempt.role]
        if (previous) previous.retired = true
        this[attempt.role] = account
        this.retry.delete(attempt.role)
        this.problems.delete(attempt.role)
        this.message = ''
        this.onChange(true)
        return 'connected'
      }
      const identity = await account.checkIdentity(token.access_token)
      if (attempt.role === 'bot' && identity.user_id === this.broadcaster?.identity.user_id) return 'same'
      if (attempt.role === 'bot' && !this.preferences.separateBot) {
        const next = { ...this.preferences, separateBot: true }
        savePrivate(this.directory + '/settings.json', next)
        this.preferences = next
      }
      account.save(token)
      const previous = this[attempt.role]
      if (previous) previous.account.retired = true
      this[attempt.role] = { account, identity }
      this.problems.delete(attempt.role)
      this.retry.delete(attempt.role)
      this.message = ''
      this.onChange(true)
      return 'connected'
    } catch {
      return 'failed'
    } finally {
      this.connecting = false
    }
  }
}
