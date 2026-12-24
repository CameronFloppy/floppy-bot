import type { Account } from './auth.ts'

import type { Redemption as Reward } from './history.ts'

export type Chat = { chatter_user_id: string, chatter_user_login: string, message: { text: string } }
type Session = { id: string, keepalive_timeout_seconds: number | null, reconnect_url: string }

/** Subscribe a fresh session to the broadcaster's chat and optionally all reward redemptions. */
export async function subscribe(twitch: Pick<Account, 'api'>, session: string, broadcaster: string, rewards: boolean, chat: Pick<Account, 'api'> = twitch, sender = broadcaster) {
  const condition = { broadcaster_user_id: broadcaster }
  const register = (type: string, filter: object, version = '1') => (type === 'channel.chat.message' ? chat : twitch).api('eventsub/subscriptions', 'POST', {
    type, version, condition: filter, transport: { method: 'websocket', session_id: session }
  })
  await Promise.all([
    register('channel.chat.message', { ...condition, user_id: sender }),
    ...(rewards ? [register('channel.channel_points_custom_reward_redemption.add', condition),
      register('channel.channel_points_custom_reward_redemption.update', condition),
      register('channel.channel_points_automatic_reward_redemption.add', condition, '2')] : [])
  ])
}

/** Keep the old socket alive until Twitch welcomes its replacement. Rebuild lost sessions with backoff. */
export function listen(onWelcome: (session: string) => Promise<void>, onChat: (event: Chat) => Promise<void>,
  onReward: (event: Reward, added: boolean) => void, healthy: () => void) {
  const seen = new Map<string, number>()
  let current: WebSocket | undefined
  let replacement: WebSocket | undefined
  let delay = 1000
  let ready = false
  let stopped = false

  /** Establish one session, watching both initial welcome and subsequent keepalives. */
  function connect(redirect?: string) {
    if (stopped) return
    const socket = new WebSocket(redirect ?? 'wss://eventsub.wss.twitch.tv/ws')
    if (redirect) replacement = socket
    else current = socket
    let timeout = 15000
    let watchdog = setTimeout(() => socket.close(), timeout)
    socket.onerror = () => socket.close()
    socket.onclose = () => {
      clearTimeout(watchdog)
      if (stopped) return
      if (socket === replacement) {
        replacement = undefined
        if (current) return
      } else if (socket === current) {
        current = undefined
        if (replacement) return
      } else return
      ready = false
      console.warn('EventSub disconnected. Reconnecting in', delay, 'ms')
      setTimeout(() => connect(), delay)
      delay = Math.min(60000, delay * 2)
    }
    socket.onmessage = async ({ data }) => {
      if (stopped) return
      try {
        const { metadata, payload } = JSON.parse(data)
        const session: Session = payload.session
        if (session?.keepalive_timeout_seconds) timeout = (session.keepalive_timeout_seconds + 5) * 1000
        clearTimeout(watchdog)
        watchdog = setTimeout(() => socket.close(), timeout)
        switch (metadata.message_type) {
          case 'session_welcome':
            if (redirect) {
              const previous = current
              current = socket
              replacement = undefined
              previous?.close()
            } else {
              await onWelcome(session.id)
              if (socket !== current) return
              ready = true
            }
            delay = 1000
            console.log('EventSub connected')
            break
          case 'session_reconnect':
            if (!replacement) connect(session.reconnect_url)
            break
          case 'revocation':
            console.error('Subscription revoked:', payload.subscription.status)
            socket.close()
            return
          case 'notification': {
            const now = Date.now()
            for (const [id, time] of seen) {
              if (now - time < 600000) break
              seen.delete(id)
            }
            if (seen.has(metadata.message_id)) return
            seen.set(metadata.message_id, now)
            if (metadata.subscription_type === 'channel.chat.message') {
              void onChat(payload.event).catch(error => console.error('Chat reply failed:', error.message))
            } else if (metadata.subscription_type.startsWith('channel.channel_points_custom_reward_redemption.')) {
              onReward(payload.event, metadata.subscription_type.endsWith('.add'))
            } else if (metadata.subscription_type === 'channel.channel_points_automatic_reward_redemption.add') {
              const { id, user_name, redeemed_at, reward } = payload.event
              onReward({ id, user_name, redeemed_at, user_input: '', status: 'FULFILLED',
                reward: { id: 'auto:' + reward.type, title: reward.type.replaceAll('_', ' '), cost: reward.channel_points } }, false)
            }
          }
        }
        if (ready) healthy()
      } catch (error) {
        console.error('EventSub error:', error instanceof Error && error.message)
        socket.close()
      }
    }
  }
  connect()
  return function stopListening() {
    stopped = true
    current?.close()
    replacement?.close()
  }
}
