import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { History, Redemption } from './history.ts'
import type { Controls } from './rewards.ts'
import { obsChoices, triggerObs, type ObsAction, type ObsConnection } from './obs.ts'

type Action = ObsAction | { kind: 'webhook', url: string }
type Mapping = { reward: string, title: string, action: Action }
type Config = { obs?: ObsConnection, mappings: Mapping[] }

/** Store destinations separately from public preferences. Never return URLs or passwords. */
export class Integrations {
  file: string
  config: Config
  constructor(directory: string) {
    this.file = join(directory, 'integrations.json')
    this.config = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : { mappings: [] }
  }

  save(config: Config) {
    writeFileSync(this.file + '.tmp', JSON.stringify(config), { mode: 0o600 })
    renameSync(this.file + '.tmp', this.file)
    this.config = config
  }

  status() {
    return {
      obs: this.config.obs?.address,
      mappings: this.config.mappings.map(({ reward, title, action }) => ({
        reward, title, action: action.kind === 'webhook' ? { kind: 'webhook' } : action
      }))
    }
  }

  async connect(address: string, password: string) {
    const url = typeof address === 'string' && URL.parse(address)
    if (!url || !['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' ||
      url.search || url.hash || typeof password !== 'string') throw new Error('Enter an OBS WebSocket address and password.')
    const obs = { address: url.origin, password }
    try { await obsChoices(obs, 'scenes', '') }
    catch { throw new Error('Could not connect. Check OBS WebSocket settings, address and password.') }
    this.save({ ...this.config, obs })
  }

  async choices(kind: string, scene: string) {
    if (!this.config.obs || !['media', 'sources', 'scenes'].includes(kind)) throw new Error('Connect OBS first.')
    try { return await obsChoices(this.config.obs, kind, scene) }
    catch { throw new Error('Check the OBS connection and scene name.') }
  }

  remove(reward: string) {
    this.save({ ...this.config, mappings: this.config.mappings.filter(mapping => mapping.reward !== reward) })
  }

  set(reward: string, title: string, input: Record<string, unknown>) {
    const { kind, scene, source, seconds } = input
    let action: Action
    if (kind === 'webhook') {
      const url = typeof input.url === 'string' && URL.parse(input.url)
      if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
        throw new Error('Enter an HTTP or HTTPS webhook URL without embedded credentials or a fragment.')
      }
      action = { kind, url: url.href }
    } else {
      if (!this.config.obs || (kind !== 'show' && kind !== 'media' && kind !== 'scene') ||
        typeof scene !== 'string' || (kind !== 'media' && !scene.trim()) ||
        typeof source !== 'string' || (kind !== 'scene' && !source.trim()) ||
        typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < 1 || seconds > 300) {
        throw new Error('Connect OBS, choose the target and use a duration of 1–300 seconds.')
      }
      action = { kind, scene, source, seconds }
    }
    const mappings = this.config.mappings.filter(mapping => mapping.reward !== reward)
    this.save({ ...this.config, mappings: [...mappings, { reward, title, action }] })
  }

  /** Record before dispatch. Replayed messages and Twitch status changes must never repeat an action. */
  async redeem(history: History, item: Redemption, added: boolean, controls: Controls) {
    const fresh = history.record(item, false)
    if (!fresh || !added || item.status.toUpperCase() === 'CANCELED') return
    const action = this.config.mappings.find(mapping => mapping.reward === item.reward.id)?.action
    if (!action) return
    const pending = item.status.toUpperCase() === 'UNFULFILLED'
    if (pending) history.status(item.id, 'PROCESSING')
    try {
      if (action.kind === 'webhook') {
        const response = await fetch(action.url, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ redemption_id: item.id, reward_id: item.reward.id, title: item.reward.title,
            cost: item.reward.cost, redeemed_at: item.redeemed_at }),
          redirect: 'error', signal: AbortSignal.timeout(8000)
        })
        void response.body?.cancel().catch(() => {})
        if (!response.ok) throw new Error('Webhook rejected')
      } else {
        if (!this.config.obs) throw new Error('OBS unavailable')
        await triggerObs(this.config.obs, action)
      }
      if (pending) {
        const owned = controls.canManage(item.reward.id)
        history.status(item.id, owned ? 'ACCEPTED' : 'UNFULFILLED')
        if (owned) await controls.fulfillAccepted()
      }
    } catch {
      history.status(item.id, 'REVIEW')
      console.warn('Check integration and redemption before resolving manually:', item.id)
    }
  }
}
