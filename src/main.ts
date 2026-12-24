import { createReward } from './rewards.ts'
import { mkdirSync } from 'node:fs'
import { issueSetupCode } from './access.ts'
import { startBot } from './bot.ts'
import { Settings } from './settings.ts'

/** Run one setup action or start the bot and its private administration UI. */
async function main() {
  const [action = 'start', argument] = process.argv.slice(2)
  process.umask(0o077)
  mkdirSync('data', { recursive: true })
  if (action === 'setup-code') {
    if (!process.stdout.isTTY) throw new Error('Run setup-code in an interactive terminal.')
    console.log('One-time setup code (10 minutes):', issueSetupCode('data'))
    return
  }
  const settings = new Settings(action === 'dashboard')
  const { rewards: rewardsEnabled } = settings.preferences
  if (action === 'auth-spotify') return settings.account('spotify').authorize()
  if (action === 'devices') {
    const { devices } = await settings.account('spotify').api('me/player/devices')
    for (const device of devices) console.log(device.name, device.is_active ? '(active)' : '')
    return
  }
  if (action === 'dashboard' || action === 'start') {
    await startBot(settings)
    console.log('Dashboard on port 8787')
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
    const song = action === 'create-reward'
    const id = await createReward(twitch, user_id, song ? 'Song Request' : process.argv[4], Number(argument), song)
    console.log(song ? 'SONG_REWARD_ID=' + id : 'Created reward ' + id)
    return
  }
  throw new Error('Unknown command')
}

main().catch(error => {
  console.error(error.message)
  process.exit(1)
})
