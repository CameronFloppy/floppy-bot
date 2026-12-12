import { writeFileSync, mkdirSync } from 'node:fs'
import { Account, rewardsEnabled, setting } from './auth.ts'
import { Commands, createChatHandler } from './chat.ts'
import { dashboard } from './admin.ts'
import { listen, subscribe } from './events.ts'
import { rewardControls, type Controls } from './rewards.ts'
import { History } from './history.ts'
import { songWorker } from './songs.ts'

/** Run one setup action or start the bot and its private administration UI. */
async function main() {
  const [action = 'start', argument] = process.argv.slice(2)
  process.umask(0o077)
  if (action === 'auth-spotify') return new Account('spotify').authorize()
  if (action === 'devices') {
    const { devices } = await new Account('spotify').api('me/player/devices')
    for (const device of devices) console.log(device.name, device.is_active ? '(active)' : '')
    return
  }
  mkdirSync('data', { recursive: true })
  const history = new History('data/history.sqlite')
  if (action === 'dashboard') {
    return startDashboard(history, 'Offline', false, () => false)
  }
  const twitch = new Account('twitch')
  if (action === 'auth-twitch') return twitch.authorize()
  const { user_id, login } = await twitch.validate()
  const broadcaster = 'broadcaster_id=' + user_id
  const rewardsPath = 'channel_points/custom_rewards?' + broadcaster
  if (action === 'create-reward' || action === 'create-manual' || action === 'rewards') {
    if (!rewardsEnabled) throw new Error('Enable rewards and reauthorize Twitch first')
    if (action === 'rewards') {
      const { data } = await twitch.api(rewardsPath)
      for (const reward of data) console.log(reward.id, reward.title, reward.cost)
      return
    }
    const cost = Number(argument)
    if (!Number.isSafeInteger(cost) || cost < 1) throw new Error('Supply a positive integer cost')
    if (action === 'create-manual') {
      const title = process.argv[4]?.trim()
      if (!title || title.length > 45) throw new Error('Supply a reward title of 1–45 characters')
      const result = await twitch.api(rewardsPath, 'POST', { title, cost, should_redemptions_skip_request_queue: false })
      console.log('Created reward', result.data[0].id)
      return
    }
    const { data } = await twitch.api(rewardsPath, 'POST', {
      title: 'Song Request', cost, is_user_input_required: true, should_redemptions_skip_request_queue: false,
      prompt: 'Spotify track link or artist and song title. For private listening only.',
      is_global_cooldown_enabled: true, global_cooldown_seconds: 60
    })
    console.log('SONG_REWARD_ID=' + data[0].id)
    return
  }
  if (action !== 'start') throw new Error('Unknown command')
  const rewardId = process.env.SONG_REWARD_ID?.trim()
  let sync: (() => Promise<void>) | undefined
  if (rewardId) {
    if (!rewardsEnabled) throw new Error('Set REWARDS_ENABLED=true first')
    const { data } = await twitch.api(rewardsPath + '&only_manageable_rewards=true&id=' + encodeURIComponent(rewardId))
    const reward = data[0]
    if (!reward?.is_user_input_required || reward.should_redemptions_skip_request_queue) {
      throw new Error('Use a bot-created reward requiring input and manual fulfillment')
    }
    const spotify = new Account('spotify')
    await spotify.access()
    sync = songWorker(history, twitch, user_id, rewardId, spotify, setting('SPOTIFY_DEVICE_NAME'))
  }
  const controls = rewardsEnabled ? await rewardControls(twitch, history, user_id) : undefined
  let heartbeat = 0
  const commands = startDashboard(history, login, Boolean(sync), () => Date.now() - heartbeat < 60000, controls)
  const reply = createChatHandler(commands)
  setInterval(async () => {
    try {
      if ((await twitch.validate()).user_id !== user_id) throw new Error('Account changed')
    } catch (error) {
      console.error('Twitch validation failed:', error instanceof Error && error.message)
      process.exit(1)
    }
  }, 55 * 60000)
  if (sync) setInterval(sync, 60000)
  listen(async session => {
    await subscribe(twitch, session, user_id, rewardsEnabled)
    void sync?.()
  }, async event => {
    if (event.chatter_user_id === user_id && !event.message.text.startsWith('!')) return
    const message = reply(event.chatter_user_login, event.message.text)
    if (!message) return
    const result = await twitch.api('chat/messages', 'POST', { broadcaster_id: user_id, sender_id: user_id, message })
    if (!result.data[0].is_sent) console.warn('Twitch dropped reply:', result.data[0].drop_reason?.code)
  }, event => {
    history.record(event, event.reward.id === rewardId)
    if (event.reward.id === rewardId) void sync?.()
  }, () => {
    if (Date.now() - heartbeat > 5000) {
      heartbeat = Date.now()
      writeFileSync('/tmp/floppy-heartbeat', String(heartbeat))
    }
  })
}

/** Keep local development on loopback. Docker publishes the internal port only to host loopback. */
function startDashboard(history: History, login: string, songs: boolean, online: () => boolean, controls?: Controls) {
  const commands = new Commands('data/commands.sqlite', songs)
  const server = dashboard(commands, history, setting('ADMIN_PASSWORD'), login, online, controls)
  server.listen(8787, process.env.IN_CONTAINER === 'true' ? '0.0.0.0' : '127.0.0.1',
    () => console.log('Dashboard on port 8787'))
  return commands
}

main().catch(error => {
  console.error(error.message)
  process.exit(1)
})
