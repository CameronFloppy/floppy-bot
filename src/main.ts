import { mkdirSync } from 'node:fs'
import { setting } from './auth.ts'
import { Commands } from './chat.ts'
import { dashboard } from './admin.ts'
import { Settings } from './settings.ts'
import { runtime } from './runtime.ts'
import { History } from './history.ts'


/** Run one setup action or start the bot and its private administration UI. */
async function main() {
  const [action = 'start', argument] = process.argv.slice(2)
  process.umask(0o077)
  mkdirSync('data', { recursive: true })
  const settings = new Settings(action === 'dashboard')
  const { rewards: rewardsEnabled } = settings.preferences
  if (action === 'auth-spotify') return settings.account('spotify').authorize()
  if (action === 'devices') {
    const { devices } = await settings.account('spotify').api('me/player/devices')
    for (const device of devices) console.log(device.name, device.is_active ? '(active)' : '')
    return
  }
  if (action === 'dashboard' || action === 'start') {
    const history = new History('data/history.sqlite')
    const commands = new Commands('data/commands.sqlite', false)
    await settings.maintain()
    const live = runtime(settings, history, commands)
    const server = dashboard(commands, history, setting('ADMIN_PASSWORD'), live.online, settings, live.controls)
    server.listen(8787, process.env.IN_CONTAINER === 'true' ? '0.0.0.0' : '127.0.0.1',
      () => console.log('Dashboard on port 8787'))
    return
  }
  const twitch = settings.account('broadcaster')
  if (action === 'auth-twitch') return twitch.authorize()
  const { user_id } = await twitch.validate()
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
  throw new Error('Unknown command')
}

main().catch(error => {
  console.error(error.message)
  process.exit(1)
})
