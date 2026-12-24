import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

export type ObsConnection = { address: string, password: string }
export type ObsAction = { kind: 'show' | 'media' | 'scene', scene: string, source: string, seconds: number }

const hash = (text: string) => createHash('sha256').update(text).digest('base64')

/** Use one authenticated OBS WebSocket v5 connection per operation, without subscribing to events. */
async function withObs<T>(config: ObsConnection, run: (request: (name: string, data?: object) => Promise<any>) => Promise<T>) {
  const socket = new WebSocket(config.address)
  let receive: (data: any) => void
  let fail: () => void
  let timeout: NodeJS.Timeout
  function next() {
    return new Promise<any>((resolve, reject) => {
      receive = value => { clearTimeout(timeout); resolve(value) }
      fail = () => { clearTimeout(timeout); reject(new Error('OBS connection or request failed.')) }
      timeout = setTimeout(fail, 5000)
      if (socket.readyState > 1) fail()
    })
  }
  socket.onclose = socket.onerror = () => fail()
  socket.onmessage = event => {
    try { receive(JSON.parse(event.data)) } catch { fail() }
  }
  try {
    const hello = await next()
    if (hello.op !== 0) throw new Error('Expected OBS WebSocket v5.')
    const auth = hello.d.authentication
    const authentication = auth ? hash(hash(config.password + auth.salt) + auth.challenge) : undefined
    socket.send(JSON.stringify({ op: 1, d: { rpcVersion: 1, eventSubscriptions: 0, authentication } }))
    if ((await next()).op !== 2) throw new Error('OBS rejected sign-in.')
    return await run(async (requestType, requestData = {}) => {
      const requestId = randomUUID()
      socket.send(JSON.stringify({ op: 6, d: { requestType, requestData, requestId } }))
      const { op, d } = await next()
      if (op !== 7 || d.requestId !== requestId || !d.requestStatus.result) throw new Error('OBS rejected the action.')
      return d.responseData
    })
  } finally { socket.close() }
}

/** Query names for setup without changing the stream. */
export function obsChoices(config: ObsConnection, kind: string, sceneName: string) {
  return withObs<string[]>(config, async request => {
    if (kind === 'scenes') return (await request('GetSceneList')).scenes.map((s: { sceneName: string }) => s.sceneName)
    if (kind === 'media') return (await request('GetInputList')).inputs
      .filter((s: { inputKind: string }) => ['ffmpeg_source', 'vlc_source'].includes(s.inputKind))
      .map((s: { inputName: string }) => s.inputName)
    return (await request('GetSceneItemList', { sceneName })).sceneItems.map((s: { sourceName: string }) => s.sourceName)
  })
}

const showing = new Set<string>()

/** Do not hide an already visible source or let overlapping timers interrupt each other. */
export async function triggerObs(config: ObsConnection, action: ObsAction) {
  const { scene: sceneName, source: sourceName, seconds, kind } = action
  if (kind === 'media') return withObs(config, request => request('TriggerMediaInputAction',
    { inputName: sourceName, mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_RESTART' }))
  if (kind === 'scene') return withObs(config, request => request('SetCurrentProgramScene', { sceneName }))
  const key = JSON.stringify([sceneName, sourceName])
  if (showing.has(key)) throw new Error('Source already in use.')
  showing.add(key)
  try {
    const item = await withObs(config, async request => {
      const { sceneItemId } = await request('GetSceneItemId', { sceneName, sourceName })
      const target = { sceneName, sceneItemId }
      if ((await request('GetSceneItemEnabled', target)).sceneItemEnabled) throw new Error('Source already visible.')
      await request('SetSceneItemEnabled', { ...target, sceneItemEnabled: true })
      return target
    })
    await delay(seconds * 1000)
    await withObs(config, request => request('SetSceneItemEnabled', { ...item, sceneItemEnabled: false }))
  } finally { showing.delete(key) }
}
