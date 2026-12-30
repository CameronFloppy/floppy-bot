import { serverAccess } from '../src/access.ts'
import { Settings } from '../src/settings.ts'
import { rewardControls } from '../src/rewards.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Commands, createChatHandler } from '../src/chat.ts'
import { History } from '../src/history.ts'
import { dashboard } from '../src/admin.ts'
import { queueSong, Redemptions, trackId } from '../src/songs.ts'
import { subscribe } from '../src/events.ts'
import { HttpError } from '../src/auth.ts'

const hello = { name: '!Hello', response: 'Welcome {user}', enabled: true }
const item = { id: 'request', user_name: 'Viewer', user_input: 'Artist - Song', status: 'unfulfilled',
  redeemed_at: new Date().toISOString(), reward: { id: 'reward', title: 'Song Request', cost: 100 } }

test('live command changes, substitutions and both cooldowns', () => {
  const commands = new Commands(':memory:', false)
  const reply = createChatHandler(commands, 0)
  assert.equal(reply('cam', '!hello', 0), undefined)
  commands.save(hello)
  assert.equal(reply('cam', '!HELLO there', 0), 'Welcome cam')
  assert.equal(reply('bob', '!ping', 1000), undefined)
  assert.equal(reply('cam', '!ping', 5000), undefined)
  assert.equal(reply('bob', '!ping', 6000), 'Pong!')
  commands.save({ ...hello, enabled: false }, '!hello')
  assert.doesNotMatch(reply('cam', '!help', 12000)!, /!hello|!sr/)
  assert.equal(reply('cam', '!hello', 30000), undefined)
  assert.throws(() => commands.save(hello))
  commands.remove('!ping')
  assert.equal(reply('cam', '!ping', 40000), undefined)
  assert.doesNotMatch(reply('cam', '!help', 40000)!, /!ping/)
  assert.throws(() => commands.save({ ...hello, name: '!bad name' }))
  assert.throws(() => commands.save({ ...hello, response: '!ping' }))
})

test('deleting every built-in survives restart and restoring brings back dynamic chat replies', t => {
  const directory = mkdtempSync(join(tmpdir(), 'floppy-commands-'))
  const path = join(directory, 'commands.sqlite')
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const original = new Commands(path, true)
  const defaults = original.list()
  for (const command of defaults) original.remove(command.name)
  original.db.close()

  const reopened = new Commands(path, true)
  assert.deepEqual(reopened.list(), [])
  assert.equal(reopened.missingDefaults().length, defaults.length)
  const reply = createChatHandler(reopened, 0)
  assert.equal(reply('cam', '!help'), undefined)
  assert.equal(reply('cam', '!botuptime'), undefined)
  assert.throws(() => reopened.save({ ...hello, name: '!HELP' }), /reserved/)
  reopened.restoreDefaults()
  assert.deepEqual(reopened.list(), defaults)
  assert.match(reply('cam', '!help', 0)!, /!ping/)
  assert.equal(reply('cam', '!botuptime', 120000), 'Bot online for 2 minutes.')
  reopened.db.close()

  const restored = new Commands(path, true)
  assert.deepEqual(restored.list(), defaults)
  restored.db.close()
})

test('restore preserves disabled switches, custom replies and song availability', () => {
  const commands = new Commands(':memory:', false)
  assert.deepEqual(commands.missingDefaults(), [])
  const disabled = { ...commands.list().find(c => c.name === '!ping')!, enabled: false }
  commands.save(disabled, '!ping')
  commands.save(hello)
  commands.songsEnabled = true
  commands.remove('!sr')
  commands.songsEnabled = false
  assert.deepEqual(commands.missingDefaults(), ['!sr'])
  assert.throws(() => commands.save({ ...hello, name: '!sr' }, '!hello'), /reserved/)
  commands.restoreDefaults()
  commands.restoreDefaults()
  assert.deepEqual(commands.missingDefaults(), [])
  assert.equal(commands.list().some(c => c.name === '!sr'), false)
  assert.deepEqual(commands.list().find(c => c.name === '!ping'), disabled)
  assert.equal(commands.list().find(c => c.name === '!hello')?.response, hello.response)
  commands.songsEnabled = true
  assert.equal(commands.list().find(c => c.name === '!sr')?.enabled, true)
  assert.equal(createChatHandler(commands)('cam', '!sr'), 'Redeem Song Request with a supported track link or artist and title.')
})

test('admin API updates chat immediately and requires authentication and same origin', async t => {
  const commands = new Commands(':memory:', true)
  const history = new History(':memory:')
  const password = 'example-password-test'
  const server = dashboard(commands, history, serverAccess(':memory:', password, () => {}).authorize, () => true, new Settings(true, ':memory:'))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close() })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const origin = 'http://127.0.0.1:' + address.port
  const url = origin + '/api/commands'
  assert.equal((await fetch(url)).status, 401)
  const headers = { Authorization: 'Basic ' + Buffer.from('admin:' + password).toString('base64'),
    'Content-Type': 'application/json', origin: 'http://example.org' }
  const init = { method: 'POST', headers, body: JSON.stringify(hello) }
  assert.equal((await fetch(url, init)).status, 403)
  headers.origin = origin
  assert.equal((await fetch(url, init)).status, 200)
  assert.equal(createChatHandler(commands)('amy', '!hello'), 'Welcome amy')
  assert.equal((await fetch(url + '/!hello', { method: 'DELETE', headers })).status, 200)
  assert.equal(createChatHandler(commands)('amy', '!hello'), undefined)
  const remove = await fetch(url + '/!ping', { method: 'DELETE', headers })
  assert.deepEqual((await remove.json()).missingDefaults, ['!ping'])
  const restore = url + '/restore-defaults'
  assert.equal((await fetch(restore, { method: 'POST' })).status, 401)
  assert.equal((await fetch(restore, { headers })).status, 404)
  assert.equal((await fetch(restore, { method: 'POST', headers: { ...headers, origin: 'https://example.org' } })).status, 403)
  assert.equal(createChatHandler(commands)('amy', '!ping'), undefined)
  const result = await fetch(restore, { method: 'POST', headers })
  assert.deepEqual((await result.json()).missingDefaults, [])
  assert.equal(createChatHandler(commands)('amy', '!ping'), 'Pong!')
  assert.equal(createChatHandler(commands)('amy', '!hello'), undefined)
})

test('Twitch subscriptions include redemption additions and updates only when requested', async () => {
  const types: string[] = []
  const api = async (_path: string, _method?: string, body?: object) => types.push((body as { type: string }).type)
  await subscribe({ api }, 'abc', '123', false)
  assert.deepEqual(types, ['channel.chat.message'])
  await subscribe({ api }, 'abc', '123', true)
  assert.equal(types.length, 5)
  assert.match(types[2], /redemption.add$/)
  assert.match(types[3], /redemption.update$/)
  assert.match(types[4], /automatic_reward_redemption.add$/)
})

test('song and other history handle duplicates and delayed notifications', () => {
  const history = new History(':memory:')
  history.record(item, true)
  history.match(item.id, 'Track', 'abc')
  history.record({ ...item, status: 'fulfilled' }, true)
  history.record(item, true)
  history.record({ ...item, id: 'other', status: 'canceled' }, false)
  assert.equal(history.recent(true).length, 1)
  assert.equal(history.recent(true)[0].status, 'FULFILLED')
  assert.equal(history.recent(true)[0].track, 'Track')
  assert.equal(history.recent(false)[0].status, 'CANCELED')
  assert.equal(history.recent(false)[0].input, '')
})

const id = '1234567890123456789012'
const song = { uri: 'spotify:track:' + id, explicit: false }
const device = { name: 'Desktop', is_active: true, id: 'pc' }

test('Spotify accepts track URLs and queues only to a uniquely matching active device', async () => {
  const link = 'https://open.spotify.com/track/' + id + '?si=x'
  assert.equal(trackId(link), id)
  assert.equal(trackId(song.uri), id)
  let devices = [device]
  const writes: string[] = []
  const api = async (path: string, method?: string) => {
    if (method === 'POST') return writes.push(path)
    if (path === 'tracks/' + id) return song
    if (path === 'me/player/devices') return { devices }
    throw new Error('Unexpected call')
  }
  assert.equal(await queueSong({ api }, 'Desktop', link), 'FULFILLED')
  assert.equal(await queueSong({ api }, 'Phone', link), 'CANCELED')
  devices = [device, device]
  assert.equal(await queueSong({ api }, 'Desktop', link), 'CANCELED')
  devices = [{ ...device, is_active: false }]
  assert.equal(await queueSong({ api }, 'Desktop', link), 'CANCELED')
  assert.deepEqual(writes, ['me/player/queue?uri=spotify%3Atrack%3A' + id + '&device_id=pc'])
})

test('search rejects disallowed tracks and distinguishes rejected from uncertain writes', async () => {
  let explicit = true
  let status = 403
  let writes = 0
  const api = async (path: string) => {
    if (path.startsWith('search?')) return { tracks: { items: [{ ...song, explicit }] } }
    if (path.endsWith('devices')) return { devices: [device] }
    writes++
    throw new HttpError('Spotify', status)
  }
  process.env.ALLOW_EXPLICIT = 'false'
  assert.equal(await queueSong({ api }, 'Desktop', 'artist title'), 'CANCELED')
  assert.equal(writes, 0)
  explicit = false
  assert.equal(await queueSong({ api }, 'Desktop', 'artist title'), 'CANCELED')
  status = 503
  assert.equal(await queueSong({ api }, 'Desktop', 'artist title'), 'REVIEW')
  assert.equal(writes, 2)
})

test('Twitch retry does not repeat a Spotify write and ambiguous queue results remain pending', async () => {
  const journal = new Redemptions(':memory:')
  let calls = 0
  const queue = async () => { calls++; return 'FULFILLED' as const }
  const updates: string[] = []
  const update = async (status: string) => { updates.push(status) }
  await assert.rejects(journal.process(item, queue, async () => { throw new Error('Disconnected') }))
  await journal.process(item, queue, update)
  await journal.process(item, queue, update)
  const uncertain = { ...item, id: 'uncertain' }
  await journal.process(uncertain, async () => 'REVIEW', update)
  await journal.process(uncertain, queue, update)
  assert.equal(calls, 1)
  assert.deepEqual(updates, ['FULFILLED'])
})

test('manual actions require ownership and exclude automated or already resolved redemptions', async () => {
  const history = new History(':memory:')
  history.record(item, false)
  history.record({ ...item, id: 'song' }, true)
  history.record({ ...item, id: 'other', reward: { ...item.reward, id: 'foreign' } }, false)
  const writes: string[] = []
  const controls = await rewardControls({ api: async (path, method) => {
    if (method === 'PATCH') writes.push(path)
    return { data: [{ id: 'reward' }] }
  } }, history, '123')
  await assert.rejects(controls.resolve('song', 'FULFILLED'))
  await assert.rejects(controls.resolve('other', 'CANCELED'))
  await assert.rejects(controls.resolve(item.id, 'PENDING'))
  await controls.resolve(item.id, 'FULFILLED')
  await assert.rejects(controls.resolve(item.id, 'CANCELED'))
  history.status('song', 'REVIEW')
  await controls.resolve('song', 'CANCELED')
  assert.equal(writes.length, 2)
  assert.match(writes[0], /reward_id=reward&id=request/)
})
