import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { History } from '../src/history.ts'
import { Integrations } from '../src/integrations.ts'
import { rewardControls } from '../src/rewards.ts'

const item = { id: '123', status: 'unfulfilled', redeemed_at: 'today', user_name: 'viewer', user_input: 'private',
  reward: { id: 'abc', title: 'Flash', cost: 200 } }

async function fixture(t: TestContext, owned = true) {
  const dir = mkdtempSync(join(tmpdir(), 'bot-actions-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const history = new History(':memory:')
  const writes: object[] = []
  const controls = await rewardControls({ api: async (_path, method, body) => {
    if (method === 'PATCH') writes.push(body!)
    return { data: owned ? [item.reward] : [] }
  } }, history, 'channel')
  const integrations = new Integrations(dir)
  integrations.set('abc', 'Flash', { kind: 'webhook', url: 'http://homeassistant.local/api/webhook/private' })
  return { integrations, history, writes, controls, dir }
}

test('webhook fires once, accepts only a successful response and clears the Twitch queue', async t => {
  const { history, writes, controls, dir } = await fixture(t)
  const actions = new Integrations(dir)
  assert.doesNotMatch(JSON.stringify(actions.status()), /private|homeassistant/)
  let sent = 0
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    sent++
    assert.equal(options.redirect, 'error')
    assert.equal(options.method, 'POST')
    assert.doesNotMatch(String(options.body), /private|viewer/)
    return new Response(null, { status: 204 })
  })
  await Promise.all([actions.redeem(history, item, true, controls), actions.redeem(history, item, true, controls)])
  await actions.redeem(history, { ...item, id: 'update' }, false, controls)
  assert.equal(sent, 1)
  assert.deepEqual(writes, [{ status: 'FULFILLED' }])
  assert.equal(history.pending(item.id), undefined)
})

test('failed, manual and externally owned redemptions do not trigger automatic Twitch writes', async t => {
  const { integrations, history, writes, controls } = await fixture(t, false)
  assert.throws(() => integrations.set('abc', 'Flash', { kind: 'webhook', url: 'file:///tmp/file' }))
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: ++calls === 1 ? 500 : 200 }))
  await integrations.redeem(history, item, true, controls)
  assert.equal(history.recent(false)[0].status, 'REVIEW')
  await integrations.redeem(history, { ...item, id: 'external' }, true, controls)
  integrations.remove('abc')
  await integrations.redeem(history, { ...item, id: 'manual' }, true, controls)
  assert.equal(calls, 2)
  assert.equal(writes.length, 0)
  assert.ok(history.pending('manual'))
})

test('OBS signs in, lists targets, switches scenes, restarts media and restores hidden sources', async t => {
  const { integrations, history, writes, controls } = await fixture(t)
  const requests: any[] = []
  class Socket {
    readyState = 1
    onmessage!: (event: { data: string }) => void
    constructor() { this.reply(0, { authentication: { salt: 'salt', challenge: 'challenge' } }) }
    reply(op: number, d: object) { queueMicrotask(() => this.onmessage({ data: JSON.stringify({ op, d }) })) }
    send(message: string) {
      const { op, d } = JSON.parse(message)
      if (op === 1) {
        assert.ok(d.authentication && d.authentication !== 'private')
        this.reply(2, {})
        return
      }
      requests.push(d)
      this.reply(7, { requestId: d.requestId, requestStatus: { result: true },
        responseData: { scenes: [{ sceneName: 'Main' }], sceneItemId: 5, sceneItemEnabled: false } })
    }
    close() {}
  }
  const original = globalThis.WebSocket
  globalThis.WebSocket = Socket as unknown as typeof WebSocket
  t.after(() => { globalThis.WebSocket = original })
  await integrations.connect('ws://127.0.0.1:4455', 'private')
  assert.doesNotMatch(JSON.stringify(integrations.status()), /private/)
  for (const kind of ['scene', 'media', 'show']) {
    integrations.set('abc', 'Flash', { kind, scene: 'Main', source: 'Pop', seconds: 1 })
    await integrations.redeem(history, { ...item, id: kind }, true, controls)
  }
  assert.deepEqual(requests.map(r => r.requestType), ['GetSceneList', 'SetCurrentProgramScene', 'TriggerMediaInputAction',
    'GetSceneItemId', 'GetSceneItemEnabled', 'SetSceneItemEnabled', 'SetSceneItemEnabled'])
  assert.equal(requests.at(-2).requestData.sceneItemEnabled, true)
  assert.equal(requests.at(-1).requestData.sceneItemEnabled, false)
  assert.equal(writes.length, 3)
})

test('a Twitch outage retries only the acknowledgement of an accepted webhook', async t => {
  const { history, integrations } = await fixture(t)
  let attempts = 0
  const controls = await rewardControls({ api: async (_path, method) => {
    if (method === 'PATCH' && ++attempts === 1) throw new TypeError('offline')
    return { data: [item.reward] }
  } }, history, 'channel')
  const sent = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 204 }))
  await integrations.redeem(history, item, true, controls)
  assert.equal(history.accepted().length, 1)
  assert.equal(history.pending(item.id), undefined)
  await integrations.redeem(history, item, true, controls)
  await controls.fulfillAccepted()
  assert.equal(attempts, 2)
  assert.equal(sent.mock.callCount(), 1)
  assert.equal(history.recent(false)[0].status, 'FULFILLED')
})
