import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { History } from '../src/history.ts'
import { Settings } from '../src/settings.ts'
import { reviewLink, songHandler, songProvider } from '../src/songs.ts'
import { createReward } from '../src/rewards.ts'

const song = { id: 'redemption', status: 'unfulfilled', user_name: 'viewer', user_input: 'Artist - Title',
  redeemed_at: 'today', reward: { id: 'song', title: 'Song', cost: 1 } }

function fixture(t: TestContext) {
  for (const key of ['YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET']) delete process.env[key]
  const dir = mkdtempSync(join(tmpdir(), 'music-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const settings = new Settings(true, dir)
  const history = new History(':memory:')
  history.record(song, true)
  return { settings, history }
}

test('manual modes route one request by link or default and never call a provider', async t => {
  const { settings, history } = fixture(t)
  settings.update({ ...settings.preferences, appleMode: 'manual', spotifyMode: 'manual', youtubeMode: 'manual',
    amazonMode: 'manual', defaultService: 'amazon' })
  const music = new Settings(true, settings.directory).preferences
  const handle = songHandler(music, undefined, settings.apple, history, () => true)
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'))
  for (const [input, service] of [
    ['https://music.apple.com/us/album/example/123?i=456', 'apple'],
    ['https://music.youtube.com/watch?v=abcdefghijk', 'youtube'],
    ['https://music.amazon.com/albums/B000TEST00?trackAsin=B000TEST01', 'amazon'],
    ['spotify:track:1234567890123456789012', 'spotify'], ['artist title', 'amazon']
  ]) {
    assert.equal(songProvider(input, music), service)
    assert.match(reviewLink(input, music).reviewUrl!, /^https:/)
    assert.equal(await handle({ ...song, user_input: input }), 'REVIEW')
  }
  assert.equal(network.mock.callCount(), 0)
  assert.equal(songProvider('https://music.apple.com.example.org/us/song/x/123', music), undefined)
  assert.equal(songProvider('https://music.youtube.com/watch?v=abcdefghijk', { ...music, youtubeMode: 'off' }), undefined)
  assert.throws(() => settings.update({ ...music, amazonMode: 'auto' } as never))
})

test('Apple Music adds a catalog item only to the chosen playlist, with ambiguous writes left for review', async t => {
  const { settings, history } = fixture(t)
  settings.apple.grant = { developer: 'fake', user: 'fake', expires: Date.now() + 60000, storefront: 'us' }
  const input = { ...song, user_input: 'https://music.apple.com/us/song/example/123' }
  let explicit = true
  let writes = 0
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    if (url.endsWith('/catalog/us/songs/123')) return Response.json({ data: [{ id: '123',
      attributes: { name: 'Track', artistName: 'Artist', contentRating: explicit ? 'explicit' : 'clean' } }] })
    assert.equal(url, 'https://api.music.apple.com/v1/me/library/playlists/p.list/tracks')
    assert.deepEqual(JSON.parse(String(options.body)), { data: [{ type: 'songs', id: '123' }] })
    if (++writes > 1) throw new Error('timeout')
    return new Response(null, { status: 204 })
  })
  const handle = songHandler({ ...settings.preferences, appleMode: 'auto', playlist: 'p.list', explicit: false },
    undefined, settings.apple, history, () => true)
  assert.equal(await handle(input), 'CANCELED')
  explicit = false
  assert.equal(await handle(input), 'FULFILLED')
  assert.equal(await handle(input), 'REVIEW')
  assert.equal(writes, 2)
  assert.doesNotMatch(JSON.stringify(settings.status()), /fake/)
})

test('Google OAuth is browser-bound, restores a separate grant and uses YouTube playlistItems', async t => {
  const { settings, history } = fixture(t)
  settings.configure('youtube', 'test-client.apps.googleusercontent.com', 'synthetic-secret')
  let writes = 0
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    if (url === 'https://oauth2.googleapis.com/token') return Response.json({
      access_token: 'fake-access', refresh_token: 'fake-refresh', expires_in: 3600
    })
    if (url.includes('/videos?')) return Response.json({ items: [{ snippet: { categoryId: '10', title: 'Track' },
      status: { privacyStatus: 'public' } }] })
    assert.equal(url, 'https://www.googleapis.com/youtube/v3/playlistItems?part=snippet')
    const { snippet } = JSON.parse(String(options.body))
    assert.equal(snippet.playlistId, 'PLexample')
    assert.equal(snippet.resourceId.videoId, 'abcdefghijk')
    writes++
    return Response.json({})
  })
  const { url, browser } = settings.begin('youtube')
  const params = new URL(url).searchParams
  assert.equal(params.get('redirect_uri'), 'http://localhost:8787/auth/youtube/callback')
  params.set('code', 'fixture')
  assert.equal(await settings.finish('twitch', params, browser), 'expired')
  assert.equal(await settings.finish('youtube', params, browser), 'connected')
  const restored = new Settings(true, settings.directory)
  await restored.maintain()
  assert.equal(restored.status().youtube, true)
  assert.equal(restored.status().spotify, false)
  assert.doesNotMatch(JSON.stringify(restored.status()), /fake-|synthetic-secret/)
  const input = { ...song, user_input: 'https://music.youtube.com/watch?v=abcdefghijk' }
  for (const explicit of [false, true]) {
    const handle = songHandler({ ...settings.preferences, youtubeMode: 'auto', youtubeList: 'PLexample', explicit },
      undefined, settings.apple, history, () => true, restored.youtube)
    assert.equal(await handle(input), explicit ? 'FULFILLED' : 'REVIEW')
  }
  assert.equal(writes, 1)
})

test('reward creation validates cost and retains queued redemptions for app fulfillment', async () => {
  const api = async (_: string, method?: string, body?: object) => {
    assert.equal(method, 'POST')
    assert.equal((body as any).should_redemptions_skip_request_queue, false)
    assert.equal((body as any).is_user_input_required, true)
    return { data: [{ id: 'fake-reward' }] }
  }
  await assert.rejects(createReward({ api }, '123', 'Song Request', 0, true))
  assert.equal(await createReward({ api }, '123', 'Song Request', 50, true), 'fake-reward')
})
