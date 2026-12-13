import type { Account } from './auth.ts'
import type { History } from './history.ts'

/** Limit manual actions to app-owned rewards, leaving active song processing to the worker. */
export async function rewardControls(twitch: Pick<Account, 'api'>, history: History, broadcaster: string) {
  const params = new URLSearchParams({ broadcaster_id: broadcaster })
  const path = 'channel_points/custom_rewards'
  const { data }: { data: { id: string, is_user_input_required: boolean, should_redemptions_skip_request_queue: boolean }[] } = await twitch.api(path + '?' + params + '&only_manageable_rewards=true')
  const owned = new Set(data.map(reward => reward.id))
  return {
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
      const query = new URLSearchParams({ broadcaster_id: broadcaster, reward_id: String(row.rewardId), id })
      await twitch.api(path + '/redemptions?' + query, 'PATCH', { status })
      history.status(id, status)
    }
  }
}

export type Controls = Awaited<ReturnType<typeof rewardControls>>
