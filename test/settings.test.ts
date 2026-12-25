import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Settings, callbacks } from '../src/settings.ts'
import { subscribe } from '../src/events.ts'
import { Commands, createChatHandler } from '../src/chat.ts'

/** Use a fresh, disposable data directory and synthetic provider identities for every test. */
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'bot-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const name of ['TWITCH_CLIENT_ID', 'TWITCH_CLIENT_SECRET', 'SPOTIFY_CLIENT_ID', 'SPOTIFY_CLIENT_SECRET']) {
    delete process.env[name]
  }
  const settings = new Settings(true, dir)
  settings.configure('twitch', 'client-twitch', 'private-twitch')
  settings.configure('spotify', 'client-spotify', 'private-spotify')
  let outage = false
  let rejected = false
  const renewals: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (outage) throw new TypeError('Offline')
    if (url.endsWith('/validate')) {
      const bot = new Headers(init.headers).get('Authorization')?.includes('bot')
      return Response.json({ user_id: bot ? '222' : '111', login: bot ? 'sender' : 'channel',
        client_id: rejected ? 'wrong-app' : 'client-twitch', scopes: ['user:read:chat', 'user:write:chat', 'channel:manage:redemptions'] })
    }
    const body = init.body as URLSearchParams
    const refresh = body.get('refresh_token')
    if (refresh) renewals.push(refresh)
    const id = body.get('code') ?? refresh?.split('-')[0]
    return Response.json({ access_token: id + '-access', expires_in: 3600,
      refresh_token: refresh && id === 'spotify' ? undefined : id + (refresh ? '-rotated' : '-refresh') })
  })
  return { settings, dir, renewals, offline(value: boolean) { outage = value }, reject() { rejected = true } }
}

/** Emulate the provider returning the same state to the initiating browser. */
function signIn(settings: Settings, role: 'broadcaster' | 'bot' | 'spotify') {
  const { browser, url } = settings.begin(role)
  const params = new URL(url).searchParams
  const provider = role === 'spotify' ? 'spotify' : 'twitch'
  assert.equal(params.get('redirect_uri'), callbacks[provider])
  if (role === 'bot') assert.equal(params.get('scope'), 'user:read:chat user:write:chat')
  params.set('code', role)
  return settings.finish(provider, params, browser)
}

test('OAuth requires matching state, browser, provider and a fresh one-time attempt', async t => {
  const { settings } = fixture(t)
  const { url, browser } = settings.begin('broadcaster')
  const params = new URL(url).searchParams
  assert.equal(await settings.finish('twitch', params, 'other'), 'expired')
  assert.equal(await settings.finish('spotify', params, browser), 'expired')
  assert.equal(await settings.finish('twitch', new URLSearchParams(), browser), 'expired')
  assert.equal(await settings.finish('twitch', params, browser), 'cancelled')
  assert.equal(await settings.finish('twitch', params, browser), 'expired')
  const next = settings.begin('bot')
  settings.attempt!.expires = 0
  assert.equal(await settings.finish('twitch', new URL(next.url).searchParams, next.browser), 'expired')
})

test('separate sender, channel and Spotify survive restart, with no secrets in status', async t => {
  const { settings, dir, reject } = fixture(t)
  settings.update({ ...settings.preferences, rewards: true, device: 'Desktop' })
  for (const role of ['broadcaster', 'bot', 'spotify'] as const) assert.equal(await signIn(settings, role), 'connected')
  assert.equal(settings.chat?.identity.login, 'sender')
  const restored = new Settings(true, dir)
  await restored.maintain()
  assert.equal(restored.broadcaster?.identity.login, 'channel')
  assert.equal(restored.chat?.identity.login, 'sender')
  assert.equal(restored.status().spotify, true)
  assert.equal(restored.preferences.device, 'Desktop')
  assert.doesNotMatch(JSON.stringify(restored.status()), /-access|-refresh|private-|client-twitch/)
  for (const file of ['spotify', 'twitch', 'twitch-bot', 'settings', 'twitch-app', 'spotify-app']) {
    assert.equal(statSync(join(dir, file + '.json')).mode & 0o777, 0o600)
  }
  const original = restored.broadcaster
  reject()
  assert.equal(await signIn(restored, 'broadcaster'), 'failed')
  assert.equal(restored.broadcaster, original)
})

test('refresh rotation persists and retains Spotify refresh tokens omitted by the provider', async t => {
  const { settings, dir, renewals } = fixture(t)
  await signIn(settings, 'broadcaster')
  await signIn(settings, 'spotify')
  const renewal = settings.status().spotifyRenewal
  for (const account of [settings.broadcaster!.account, settings.spotify!]) {
    account.token!.expires = 0
    await Promise.all([account.access(), account.access()])
  }
  assert.deepEqual(renewals, ['broadcaster-refresh', 'spotify-refresh'])
  const restored = new Settings(false, dir)
  await restored.maintain()
  assert.equal(restored.broadcaster?.account.token?.refresh_token, 'broadcaster-rotated')
  assert.equal(restored.spotify?.token?.refresh_token, 'spotify-refresh')
  assert.equal(restored.status().spotifyRenewal, renewal)
})

test('recover automatically after a connection failure without replacing a linked sender', async t => {
  const { settings, offline, dir } = fixture(t)
  await signIn(settings, 'broadcaster')
  await signIn(settings, 'bot')
  const restored = new Settings(false, dir)
  offline(true)
  await restored.maintain()
  assert.equal(restored.status().chat, undefined)
  assert.match(restored.status().message, /Retrying/)
  offline(false)
  await restored.maintain()
  assert.equal(restored.status().chat, 'sender')
  assert.equal(restored.status().message, '')
})

test('saving one settings tab preserves preferences from other tabs across restarts', t => {
  const { settings, dir } = fixture(t)
  settings.update({ rewards: true })
  settings.update({ appleMode: 'auto', defaultService: 'apple', songReward: 'song-id' })
  settings.update({ playlist: 'library.playlist' })
  const before = settings.preferences
  settings.update({ userCooldown: 30, globalCooldown: 5 })
  assert.throws(() => settings.update({ globalCooldown: 0 }))
  assert.deepEqual(new Settings(true, dir).preferences, { ...before, userCooldown: 30, globalCooldown: 5 })
})

test('settings validate cooldowns and change command timing immediately', t => {
  const { settings } = fixture(t)
  const reply = createChatHandler(new Commands(':memory:', false), 0, () => settings.preferences)
  assert.equal(reply('cam', '!ping', 0), 'Pong!')
  assert.equal(reply('cam', '!ping', 3000), undefined)
  assert.throws(() => settings.update({ ...settings.preferences, globalCooldown: -1 }))
  settings.update({ ...settings.preferences, userCooldown: 3 })
  assert.equal(reply('cam', '!ping', 4000), 'Pong!')
})

test('chat subscribes with the sender account and rewards use the broadcaster', async () => {
  const rewards: object[] = []
  const chat: object[] = []
  const collect = (items: object[]) => ({ api: async (_path: string, _method?: string, body?: object) => items.push(body!) })
  await subscribe(collect(rewards), 'socket', '111', true, collect(chat), '222')
  assert.equal(rewards.length, 3)
  assert.equal(chat.length, 1)
  assert.deepEqual((chat[0] as { condition: object }).condition, { user_id: '222', broadcaster_user_id: '111' })
})
