import { writeFileSync } from 'node:fs'
import { createChatHandler, type Commands } from './chat.ts'
import type { History } from './history.ts'
import { listen, subscribe } from './events.ts'
import { rewardControls, type Controls } from './rewards.ts'
import { songWorker } from './songs.ts'
import type { Settings } from './settings.ts'

/** Keep the UI available while accounts are missing or being replaced. */
export function runtime(settings: Settings, history: History, commands: Commands) {
  const reply = createChatHandler(commands, Date.now(), () => settings.preferences)
  let generation = 0
  let heartbeat = 0
  let controls: Controls | undefined
  let stop: (() => void) | undefined
  let timer: NodeJS.Timeout | undefined
  let lastConfig = ''

  /** Restart only affected Twitch sessions, keeping the dashboard and command database open. */
  async function connect(force = false) {
    const { rewards, songReward, device, explicit, separateBot } = settings.preferences
    const config = JSON.stringify({ rewards, songReward, device, explicit, separateBot })
    if (!force && config === lastConfig) return
    lastConfig = config
    const version = ++generation
    stop?.()
    clearInterval(timer)
    heartbeat = 0
    controls = undefined
    commands.songsEnabled = false
    const { broadcaster, chat, spotify } = settings
    if (settings.preview || !broadcaster || !chat) return
    const enabled = rewards && broadcaster.identity.scopes.includes('channel:manage:redemptions')
    const { account: twitch, identity: { user_id } } = broadcaster
    const sender = chat.identity.user_id
    let sync: (() => Promise<void>) | undefined
    settings.message = ''
    if (enabled) {
      try {
        const manager = await rewardControls(twitch, history, user_id)
        if (version !== generation) return
        controls = manager
        if (songReward && device && spotify) {
          if (!manager.canQueue(songReward)) throw new Error('Choose an eligible song reward.')
          sync = songWorker(history, twitch, user_id, songReward, spotify, device, explicit, () => generation === version)
          commands.songsEnabled = true
          timer = setInterval(sync, 60000)
        }
      } catch {
        if (version !== generation) return
        settings.message = 'Check Channel Points access and your selected song reward.'
      }
    }
    stop = listen(async session => {
      await subscribe(twitch, session, user_id, enabled && Boolean(controls), chat.account, sender)
      if (version === generation) void sync?.()
    }, async event => {
      if (generation !== version || (sender !== user_id && event.chatter_user_id === sender)) return
      const message = reply(event.chatter_user_login, event.message.text)
      if (!message) return
      const result = await chat.account.api('chat/messages', 'POST', { broadcaster_id: user_id, sender_id: sender, message })
      if (!result.data[0].is_sent) console.warn('Twitch dropped reply:', result.data[0].drop_reason?.code)
    }, event => {
      if (version !== generation) return
      history.record(event, event.reward.id === songReward)
      if (event.reward.id === songReward) void sync?.()
    }, () => {
      if (version === generation && Date.now() - heartbeat > 5000) {
        heartbeat = Date.now()
        writeFileSync('/tmp/floppy-heartbeat', String(heartbeat))
      }
    })
  }

  // A single scheduler handles Twitch's hourly validation, Spotify renewal and outage recovery.
  setInterval(() => { void settings.maintain() }, 60000)
  settings.onChange = (force = false) => { void connect(force) }
  void connect(true)
  return { online: () => Date.now() - heartbeat < 60000, controls: () => controls }
}
