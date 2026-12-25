import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { issueSetupCode, serverAccess, type Access } from '../src/access.ts'
import { desktopAccess, type DesktopAccess } from '../src/desktop-access.ts'
import { dashboard } from '../src/admin.ts'
import { Commands } from '../src/chat.ts'
import { History } from '../src/history.ts'
import { Settings } from '../src/settings.ts'

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'bot-access-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  for (const name of ['ADMIN_PASSWORD', 'TWITCH_CLIENT_ID', 'TWITCH_CLIENT_SECRET']) delete process.env[name]
  return new Settings(true, directory)
}

/** Exercise real loopback HTTP while simulating the two fixed OAuth hosts on a disposable port. */
async function serve(t: TestContext, settings: Settings, access: Access, desktop?: DesktopAccess) {
  const server = dashboard(new Commands(':memory:', false), new History(':memory:'), access, () => false, settings, undefined, desktop)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close() })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return async (path: string, headers: Record<string, string> = {}, body?: object) => {
    const req = request({ hostname: '127.0.0.1', port: address.port, path, method: body ? 'POST' : 'GET',
      headers: { host: '127.0.0.1:8787', origin: 'http://127.0.0.1:8787', 'content-type': 'application/json', ...headers } })
    req.end(JSON.stringify(body))
    const [response] = await once(req, 'response')
    const chunks: Buffer[] = []
    for await (const part of response) chunks.push(part)
    const bytes = Buffer.concat(chunks)
    return { status: response.statusCode, bytes, text: bytes.toString(), type: response.headers['content-type'], location: response.headers.location,
      cookie: response.headers['set-cookie']?.[0].split(';')[0] }
  }
}

test('first-run setup and the desktop dashboard serve the same original Twitch emote locally', async t => {
  const settings = fixture(t)
  const setup = await serve(t, settings, serverAccess(settings.directory, undefined, () => {}).authorize)
  const desktop = desktopAccess(settings, async () => {})
  const window = await serve(t, settings, desktop.authorize, desktop)
  const launch = await window('/', { 'x-floppy-launch': desktop.launch })
  for (const page of [await setup('/'), launch]) {
    assert.match(page.text, /Development was AI-assisted\. No AI-generated media was used/)
    assert.match(page.text, /<img src="\/twitch-smile\.png"/)
  }
  const path = '/twitch-smile.png'
  assert.equal((await window(path)).status, 403)
  for (const response of [await setup(path), await window(path, { cookie: launch.cookie })]) {
    assert.equal(response.type, 'image/png')
    assert.deepEqual(response.bytes, readFileSync('web' + path))
  }
})

test('server setup and the authenticated desktop serve their own help topics with the shared script', async t => {
  const settings = fixture(t)
  const setup = await serve(t, settings, serverAccess(settings.directory, undefined, () => {}).authorize)
  const desktop = desktopAccess(settings, async () => {})
  const window = await serve(t, settings, desktop.authorize, desktop)
  const launch = await window('/', { 'x-floppy-launch': desktop.launch })
  const bootstrap = await setup('/')
  assert.match(bootstrap.text, /id="guide-server"/)
  assert.doesNotMatch(bootstrap.text, /id="guide-channel"/)
  assert.equal((await setup('/settings.js')).status, 403)
  assert.equal((await window('/help.js')).status, 403)
  for (const response of [await setup('/help.js'), await window('/help.js', { cookie: launch.cookie })]) {
    assert.match(response.type, /^text\/javascript/)
    assert.deepEqual(response.bytes, readFileSync('web/help.js'))
  }
  for (const screen of [bootstrap, launch]) {
    assert.match(screen.text, /src="\/help.js"/)
    assert.match(screen.text, /<dialog id="helpDialog"/)
  }
  const topics = [...launch.text.matchAll(/id="(\w+)Panel" data-group=/g)].map(match => match[1] === 'songs' ? 'songSetup' : match[1])
  assert.ok(topics.includes('channel'))
  for (const topic of [...topics, 'commands', 'songs', 'rewards']) {
    assert.ok(launch.text.includes('id="guide-' + topic + '"'), 'Missing guide for ' + topic)
  }
})

test('server bootstrap requires local proof, protects all APIs and persists a password verifier', async t => {
  const settings = fixture(t)
  let started = 0
  const access = serverAccess(settings.directory, undefined, () => { started++ })
  const call = await serve(t, settings, access.authorize)
  assert.match((await call('/')).text, /Create your admin password/)
  assert.equal((await call('/api/setup')).status, 403)
  const password = 'test-passphrase-only'
  const code = issueSetupCode(settings.directory)
  assert.equal((await call('/initialize', { origin: 'https://example.org' }, { password, code })).status, 403)
  assert.equal((await call('/initialize', {}, { password, code: 'invalid' })).status, 403)
  assert.equal((await call('/initialize', {}, { password: 'short', code })).status, 400)
  assert.equal(started, 0)
  assert.equal((await call('/initialize', {}, { password, code })).status, 204)
  assert.equal((await call('/initialize', {}, { password, code })).status, 401)
  assert.equal(started, 1)
  assert.throws(() => issueSetupCode(settings.directory))
  const restored = serverAccess(settings.directory, undefined, () => {})
  const again = await serve(t, settings, restored.authorize)
  const auth = (value: string) => ({ authorization: 'Basic ' + Buffer.from('admin:' + value).toString('base64') })
  assert.equal((await again('/api/setup', auth('wrong'))).status, 401)
  assert.equal((await again('/api/setup', auth(password))).status, 200)
  assert.equal((await again('/api/setup')).status, 401)
})

test('desktop window authentication and browser OAuth handoff are separate and one-time', async t => {
  const settings = fixture(t)
  settings.configure('twitch', 'twitch-client', 'twitch-secret')
  let link = ''
  const desktop = desktopAccess(settings, async url => { link = url })
  const call = await serve(t, settings, desktop.authorize, desktop)
  assert.equal((await call('/')).status, 403)
  const headers = { 'x-floppy-launch': desktop.launch }
  const { cookie } = await call('/', headers)
  assert.ok(cookie)
  assert.equal((await call('/', headers)).status, 403)
  assert.equal((await call('/api/setup', { host: 'localhost:8787', cookie })).status, 403)
  const signIn = await call('/api/setup/login', { cookie }, { role: 'broadcaster' })
  assert.deepEqual(JSON.parse(signIn.text), { waiting: true })
  assert.equal(new URL(link).host, 'localhost:8787')
  const ticket = link.slice(link.indexOf('/auth/'))
  const host = 'localhost:8787'
  assert.equal((await call(ticket)).status, 403)
  const redirect = await call(ticket, { host })
  assert.equal(redirect.status, 303)
  assert.equal((await call(ticket, { host })).status, 403)
  assert.equal((await call('/api/setup', { cookie: redirect.cookie })).status, 403)
  const path = '/auth/twitch/callback?error=denied&state=' + new URL(redirect.location).searchParams.get('state')
  await call(path, { host })
  assert.equal(desktop.status(), 'waiting')
  const result = await call(path, { host, cookie: redirect.cookie })
  assert.equal(result.location, '/auth/done')
  assert.equal(desktop.status(), 'cancelled')
  assert.equal(settings.attempt, undefined)
})

test('update actions require an authenticated desktop window and a same-origin POST', async t => {
  const settings = fixture(t)
  let requests = 0
  const updates = {
    status: () => ({ version: '1.0.0' }),
    action: async () => { requests++; return { ready: false } }
  }
  const desktop = desktopAccess(settings, async () => {}, updates)
  const call = await serve(t, settings, desktop.authorize, desktop)
  const path = '/api/setup/updates'
  const body = { action: 'check' }
  assert.equal((await call(path, {}, body)).status, 403)
  const { cookie } = await call('/', { 'x-floppy-launch': desktop.launch })
  assert.equal(JSON.parse((await call('/api/setup', { cookie })).text).updates.version, '1.0.0')
  assert.equal((await call('/updates.js', { cookie })).status, 200)
  assert.equal((await call(path, { cookie, origin: 'https://example.org' }, body)).status, 403)
  assert.equal((await call(path, { cookie })).status, 403)
  assert.equal((await call(path, { cookie }, body)).status, 200)
  const server = await serve(t, settings, async () => true)
  assert.equal((await server(path, {}, body)).status, 404)
  assert.equal(JSON.parse((await server('/api/setup')).text).updates, undefined)
  assert.equal(requests, 1)
})
