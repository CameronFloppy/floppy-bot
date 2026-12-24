import { HttpError, type Account } from './auth.ts'
import type { History } from './history.ts'

/** Limit manual actions to app-owned rewards, leaving active song processing to the worker. */
export async function rewardControls(twitch: Pick<Account, 'api'>, history: History, broadcaster: string) {
  const params = new URLSearchParams({ broadcaster_id: broadcaster })
  const path = 'channel_points/custom_rewards'
  const { data }: { data: { id: string, is_user_input_required: boolean, should_redemptions_skip_request_queue: boolean }[] } = await twitch.api(path + '?' + params + '&only_manageable_rewards=true')
  const owned = new Set(data.map(reward => reward.id))
  const inFlight = new Set<string>()

  async function update(id: string, reward: string, status: string) {
    const query = new URLSearchParams({ broadcaster_id: broadcaster, reward_id: reward, id })
    await twitch.api(path + '/redemptions?' + query, 'PATCH', { status })
    history.status(id, status)
  }

  return {
    /** Retry only the Twitch acknowledgement, never the external action. */
    async fulfillAccepted() {
      for (const row of history.accepted()) {
        const id = String(row.id)
        const reward = String(row.rewardId)
        if (!owned.has(reward) || inFlight.has(id)) continue
        inFlight.add(id)
        try { await update(id, reward, 'FULFILLED') }
        catch (error) {
          if (error instanceof HttpError && error.status < 500 && error.status !== 429) history.status(id, 'REVIEW')
          console.warn('Twitch fulfillment unconfirmed:', id)
        } finally { inFlight.delete(id) }
      }
    },
    /** Require text input and manual fulfillment before queueing music. */
    canQueue(rewardId: string) {
      return data.some(row => row.id === rewardId && row.is_user_input_required && !row.should_redemptions_skip_request_queue)
    },
    canManage(rewardId: string) {
      return owned.has(rewardId)
    },
    /** Use the locally observed reward ID and state, never an arbitrary API URL from the browser. */
    async resolve(id: string, status: string) {
      const row = history.pending(id)
      if (!row || !owned.has(String(row.rewardId))) throw new Error('Manage this redemption in Twitch.')
      if (status !== 'FULFILLED' && status !== 'CANCELED') throw new Error('Invalid action.')
      await update(id, String(row.rewardId), status)
    }
  }
}

export type Controls = Awaited<ReturnType<typeof rewardControls>>

/** Create a queued reward through the broadcaster's own app so fulfillment is permitted. */
export async function createReward(twitch: Pick<Account, 'api'>, broadcaster: string, title: string, cost: number, song: boolean) {
  if (!Number.isSafeInteger(cost) || cost < 1 || cost > 1000000000) throw new Error('Supply a valid point cost.')
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 45) throw new Error('Supply a title of 1–45 characters.')
  const path = 'channel_points/custom_rewards?broadcaster_id=' + broadcaster
  const result = await twitch.api(path, 'POST', {
    title: title.trim(), cost, should_redemptions_skip_request_queue: false,
    ...(song ? {
      is_user_input_required: true, prompt: 'Supported track link or artist and song title. For private listening only.',
      is_global_cooldown_enabled: true, global_cooldown_seconds: 60
    } : {})
  })
  return result.data[0].id as string
}
