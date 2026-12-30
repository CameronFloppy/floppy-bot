import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { desktopUpdates, latestRelease } from '../desktop/updates.ts'
import { replaceApp } from '../desktop/install.ts'

const target = 'win32-x64'
const file = 'Floppy-Bot-v1.2.0-win32-x64.zip'
const tag = 'v1.2.0'
function release(tag_name: string) {
  const name = 'Floppy-Bot-' + tag_name.replace('+', '_') + '-' + target + '.zip'
  return {
    tag_name, draft: false, prerelease: false, body: '<b>changes</b>', assets: [{ name }, { name: name + '.sig' }]
  }
}
function temp(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'floppy-updates-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

test('release selection handles stable, prerelease ordering, draft, platform and missing signatures', () => {
  const list = [
    release('v1.3.0-beta.10'), release('v1.3.0-beta.2'), release('v1.1.1'),
    { ...release('v2.0.0'), draft: true }, { ...release('v1.9.0'), prerelease: true },
    release('v1.3.0-01'), release('v1.4.0/../bad'), release(tag)
  ]
  assert.equal(latestRelease(list, 'stable', target)?.tag, tag)
  assert.equal(latestRelease(list, 'stable', target)?.file, file)
  assert.equal(latestRelease([{ ...release(tag), tag_name: 'v1.2.1' }], 'stable', target), undefined)
  assert.equal(latestRelease([release('v1.2.1+build.5')], 'stable', target)?.file, 'Floppy-Bot-v1.2.1_build.5-win32-x64.zip')
  assert.equal(latestRelease(list.slice(0, 3), 'beta', target)?.tag, 'v1.3.0-beta.10')
  assert.equal(latestRelease([release('v1.2.0-rc.1'), release(tag)], 'beta', target)?.tag, tag)
  assert.equal(latestRelease(list, 'beta', 'darwin-arm64'), undefined)
  assert.equal(latestRelease([{ ...release(tag), assets: [{ name: file }] }], 'stable', target)?.signed, false)
})

/** Run the actual CI signer with an ephemeral key and mocked release service. */
function fixture(t: TestContext) {
  const directory = temp(t)
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const key = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  mkdirSync(join(directory, 'desktop'))
  writeFileSync(join(directory, 'desktop/update-public.pem'), key)
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ version: tag.slice(1) }))
  writeFileSync(join(directory, file), 'test ZIP')
  execFileSync(process.execPath, [resolve('desktop/sign.mjs'), tag, file], {
    cwd: directory, env: { UPDATE_SIGNING_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }
  })
  const state = { bytes: 'test ZIP', tag, installed: '', calls: 0, redirect: false }
  const options = {
    directory, target, version: '1.0.0', publicKey: key,
    request: async (url: string | URL | Request) => {
      state.calls++
      if (String(url).includes('/releases?')) return Response.json([release(state.tag)])
      const expected = 'https://github.com/CameronFloppy/floppy-bot/releases/download/' + state.tag + '/Floppy-Bot-' + state.tag + '-win32-x64.zip'
      assert.ok(String(url) === expected || String(url) === expected + '.sig')
      if (String(url).endsWith('.sig')) return new Response(readFileSync(join(directory, file + '.sig')))
      if (state.redirect) return Response.redirect('https://example.com/other.zip', 302)
      return new Response(state.bytes)
    },
    install: async (bytes: Buffer) => { state.installed = bytes.toString() }
  }
  return { state, options, updates: desktopUpdates(options) }
}

test('verified download waits for explicit confirmation pinned to the displayed release', async t => {
  const { state, updates } = fixture(t)
  assert.equal((await updates.action({ action: 'check' })).available, true)
  assert.equal((await updates.action({ action: 'download', tag })).ready, true)
  await assert.rejects(updates.action({ action: 'install', tag }))
  await assert.rejects(updates.action({ action: 'install', tag: 'v1.3.0', confirm: true }))
  assert.equal(state.installed, '')
  await updates.action({ action: 'install', tag, confirm: true })
  assert.equal(state.installed, 'test ZIP')
  await assert.rejects(updates.action({ action: 'install', tag, confirm: true }))
})

test('tampering, replay under a new tag and untrusted redirects fail closed', async t => {
  const { state, updates } = fixture(t)
  for (const change of [{ bytes: 'altered' }, { bytes: 'test ZIP', tag: 'v1.3.0' }, { tag, redirect: true }]) {
    Object.assign(state, change)
    await updates.action({ action: 'check' })
    const status = await updates.action({ action: 'download', tag: state.tag })
    assert.match(status.error, /verification failed/)
    assert.equal(status.ready, false)
    await assert.rejects(updates.action({ action: 'install', tag: state.tag, confirm: true }))
  }
  assert.equal(state.installed, '')
})

test('preferences survive restart, switching channels discards downloads and older versions are blocked', async t => {
  const { state, options, updates } = fixture(t)
  await updates.action({ action: 'check' })
  await updates.action({ action: 'download', tag })
  await updates.action({ action: 'preferences', channel: 'beta', automatic: false })
  assert.equal(updates.status().ready, false)
  const restored = desktopUpdates({ ...options, version: '1.10.0' })
  assert.equal(restored.status().channel, 'beta')
  const count = state.calls
  clearInterval(restored.start())
  assert.equal(state.calls, count)
  assert.equal((await restored.action({ action: 'check' })).available, false)
  await assert.rejects(restored.action({ action: 'download', tag }))
})

test('app replacement protects unrelated files and rolls back partial swaps and failed startup checks', async t => {
  for (const error of ['none', 'missing', 'startup']) {
    const dir = temp(t)
    const stage = join(dir, 'stage')
    const next = join(stage, 'next')
    mkdirSync(next, { recursive: true })
    const files = ['webview.node', 'Floppy Bot.exe']
    for (const name of files) {
      writeFileSync(join(dir, name), 'old')
      if (name !== files[1] || error !== 'missing') writeFileSync(join(next, name), 'new')
    }
    writeFileSync(join(dir, 'unrelated'), 'keep')
    const launches: boolean[] = []
    await replaceApp(stage, files, async rollback => {
      launches.push(rollback)
      if (!rollback && error === 'startup') throw new Error('startup failed')
    })
    assert.deepEqual(launches, error === 'none' ? [false] : error === 'startup' ? [false, true] : [true])
    assert.equal(readFileSync(join(dir, 'unrelated'), 'utf8'), 'keep')
    for (const name of files) assert.equal(readFileSync(join(dir, name), 'utf8'), error === 'none' ? 'new' : 'old')
  }
})

test('scheduled checks run at launch and daily without downloading or installing', async t => {
  const { state, updates } = fixture(t)
  t.mock.timers.enable({ apis: ['setInterval'] })
  const timer = updates.start()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(state.calls, 1)
  assert.equal(updates.status().available, true)
  t.mock.timers.tick(86400000 - 1)
  assert.equal(state.calls, 1)
  t.mock.timers.tick(1)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(state.calls, 2)
  await updates.action({ action: 'preferences', automatic: false, channel: 'stable' })
  t.mock.timers.tick(86400000)
  assert.equal(state.calls, 2)
  assert.equal(updates.status().ready, false)
  assert.equal(state.installed, '')
  clearInterval(timer)
})

test('unsigned releases are manual only and a failed check can be retried', async t => {
  const { options, state } = fixture(t)
  let online = false
  const updates = desktopUpdates({ ...options, request: async () => {
    if (!online) throw new Error('offline')
    return Response.json([{ ...release(tag), assets: [{ name: file }] }])
  } })
  assert.match((await updates.action({ action: 'check' })).error, /GitHub/)
  online = true
  const status = await updates.action({ action: 'check' })
  assert.equal(status.error, '')
  assert.equal(status.available, true)
  assert.equal(status.signed, false)
  await assert.rejects(updates.action({ action: 'download', tag }))
  assert.equal(state.installed, '')
})
