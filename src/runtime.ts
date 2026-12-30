import { writeFileSync } from 'node:fs'
import { createChatHandler, type Commands } from './chat.ts'
import type { History } from './history.ts'
import { listen, subscribe } from './events.ts'
import { rewardControls, type Controls } from './rewards.ts'
import { songWorker, songHandler, songConfirmation } from './songs.ts'
import type { Settings } from './settings.ts'

/** Keep the UI available while accounts are missing or being replaced. */
export function runtime(settings: Settings, history: History, commands: Commands, container = false) {
  const reply = createChatHandler(commands, Date.now(), () => settings.preferences)
  let generation = 0
  let heartbeat = 0
  let controls: Controls | undefined
  let stop: (() => void) | undefined
  let timer: NodeJS.Timeout | undefined
  let lastConfig = ''

  /** Restart only affected Twitch sessions, keeping the dashboard and command database open. */
  async function connect(force = false) {
    const { userCooldown, globalCooldown, songReplies, ...connection } = settings.preferences
    const config = JSON.stringify(connection)
    const { rewards, songReward, device, spotifyMode, appleMode, youtubeMode, amazonMode, playlist, youtubeList } = connection
    if (!force && config === lastConfig) return
    lastConfig = config
    const version = ++generation
    stop?.()
    clearInterval(timer)
    heartbeat = 0
    controls = undefined
    commands.songsEnabled = false
    const { broadcaster, chat, spotify, youtube } = settings
    if (settings.preview || !broadcaster || !chat) return
    const enabled = rewards && broadcaster.identity.scopes.includes('channel:manage:redemptions')
    const { account: twitch, identity: { user_id } } = broadcaster
    const sender = chat.identity.user_id
    const sendChat = async (message: string) => {
      const result = await chat.account.api('chat/messages', 'POST', { broadcaster_id: user_id, sender_id: sender, message })
      if (!result.data[0].is_sent) console.warn('Twitch dropped reply:', result.data[0].drop_reason?.code)
    }
    let sync: (() => Promise<void>) | undefined
    settings.message = ''
    if (enabled) {
      try {
        const manager = await rewardControls(twitch, history, user_id)
        if (version !== generation) return
        controls = manager
        void manager.fulfillAccepted()
        const spotifyReady = spotifyMode === 'manual' || (spotifyMode === 'auto' && device && spotify)
        const appleReady = appleMode === 'manual' || (appleMode === 'auto' && playlist && settings.apple.grant)
        const youtubeReady = youtubeMode === 'manual' || (youtubeMode === 'auto' && youtubeList && youtube)
        if (songReward && (spotifyReady || appleReady || youtubeReady || amazonMode === 'manual')) {
          if (!manager.canQueue(songReward)) throw new Error('Choose an eligible song reward.')
          const active = () => generation === version
          const handle = songHandler(settings.preferences, spotify, settings.apple, history, active, youtube)
          sync = songWorker(history, twitch, user_id, songReward, handle, active, settings.directory + '/requests.sqlite', async item => {
            if (!active()) return
            const message = songConfirmation(item, settings.preferences)
            if (message) await sendChat(message)
          })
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
      if (message) await sendChat(message)
    }, (event, added) => {
      if (version !== generation || !controls) return
      if (event.reward.id === songReward) {
        history.record(event, true)
        void sync?.()
      } else {
        void settings.integrations.redeem(history, event, added, controls)
          .catch(() => console.warn('Could not record redemption.'))
      }
    }, () => {
      if (version === generation && Date.now() - heartbeat > 5000) {
        heartbeat = Date.now()
        if (container) writeFileSync('/tmp/floppy-heartbeat', String(heartbeat))
      }
    })
  }

  // A single scheduler handles Twitch's hourly validation, Spotify renewal and outage recovery.
  setInterval(() => {
    void settings.maintain()
    void controls?.fulfillAccepted()
  }, 60000)
  settings.onChange = (force = false) => { void connect(force) }
  void connect(true)
  return { online: () => Date.now() - heartbeat < 60000, controls: () => controls }
}
