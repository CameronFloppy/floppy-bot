import { videoId, appendVideo } from './youtube.ts'
import { DatabaseSync } from 'node:sqlite'
import { HttpError, type Account } from './auth.ts'

import { appleId, type AppleMusic } from './apple.ts'
import type { Preferences } from './settings.ts'

type Api = Pick<Account, 'api'>
import type { History, Redemption } from './history.ts'
type Device = { name: string, id: string | null, is_active: boolean, is_restricted: boolean }
type Track = { name: string, artists: {name: string}[], uri: string, explicit: boolean, is_playable?: boolean, restrictions?: object }
type Outcome = 'FULFILLED' | 'CANCELED' | 'REVIEW'

/** Accept track links and URIs, never fetch a viewer-supplied URL. */
export function trackId(input: string) {
  return /^(?:spotify:track:|https:\/\/open\.spotify\.com\/(?:intl-[a-z]+\/)?track\/)([A-Za-z0-9]{22})(?:\?\S*)?$/.exec(input)?.[1]
}

/** Resolve a Spotify track or take the first search result, respecting content settings. */
export async function findTrack(spotify: Api, input: string, explicit = process.env.ALLOW_EXPLICIT === 'true'): Promise<Track | undefined> {
  const query = input.trim()
  const id = trackId(query)
  if (!query || query.length > 250 || (!id && /https?:|spotify:/i.test(query))) return
  const track: Track | undefined = id
    ? await spotify.api('tracks/' + id)
    : (await spotify.api('search?' + new URLSearchParams({ q: query, type: 'track', limit: '1' }))).tracks.items[0]
  if (!track || !/^spotify:track:[a-zA-Z0-9]{22}$/.test(track.uri) || track.is_playable === false || track.restrictions) return
  if (!explicit && track.explicit !== false) return
  return track
}

/** Target only the named, active desktop and distinguish uncertain writes from rejections. */
export async function queueSong(spotify: Api, deviceName: string, input: string, matched?: (track: Track) => void, explicit?: boolean, active = () => true): Promise<Outcome> {
  let writing = false
  try {
    const track = await findTrack(spotify, input, explicit)
    if (!track) return 'CANCELED'
    matched?.(track)
    const { devices }: { devices: Device[] } = await spotify.api('me/player/devices')
    const matches = devices.filter(device => device.name === deviceName)
    const device = matches[0]
    if (matches.length !== 1 || !device.id || !device.is_active || device.is_restricted) {
      console.warn('Spotify device missing, ambiguous, inactive or restricted')
      return 'CANCELED'
    }
    const params = new URLSearchParams({ uri: track.uri, device_id: device.id })
    if (!active()) return 'REVIEW'
    writing = true
    await spotify.api('me/player/queue?' + params, 'POST')
    return 'FULFILLED'
  } catch (error) {
    console.error('Spotify request failed', error instanceof HttpError ? error.message : 'network or configuration error')
    if (!writing || (error instanceof HttpError && error.status >= 400 && error.status < 500)) return 'CANCELED'
    return 'REVIEW'
  }
}

/** Journal before the external write so a crash cannot cause a duplicate queue operation. */
export class Redemptions {
  db: DatabaseSync
  constructor(filename: string) {
    this.db = new DatabaseSync(filename)
    this.db.exec('CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, outcome TEXT NOT NULL)')
  }

  /** Retry Twitch status updates independently of Spotify. Leave ambiguous results for a moderator. */
  async process(item: Redemption, queue: (query: string) => Promise<Outcome>, update: (status: string) => Promise<void>,
    review?: () => void, added?: (item: Redemption) => Promise<void>) {
    const inserted = this.db.prepare("INSERT OR IGNORE INTO requests VALUES (?, 'REVIEW')").run(item.id)
    if (inserted.changes) {
      const result = await queue(item.user_input)
      this.db.prepare('UPDATE requests SET outcome = ? WHERE id = ?').run(result, item.id)
      console.log('Song redemption', item.id, result)
      // Only the first successful write can trigger a reply. Chat failures must never block fulfillment.
      if (result === 'FULFILLED' && added) {
        try { await added(item) }
        catch { console.warn('Song confirmation failed:', item.id) }
      }
    }
    const row = this.db.prepare('SELECT outcome FROM requests WHERE id = ?').get(item.id)!
    if (row.outcome === 'REVIEW') {
      review?.()
      console.warn('Review song request manually:', item.id)
      return
    }
    if (row.outcome === 'DONE') return
    await update(String(row.outcome))
    this.db.prepare("UPDATE requests SET outcome = 'DONE' WHERE id = ?").run(item.id)
  }
}

type Music = Pick<Preferences, 'device' | 'explicit' | 'spotifyMode' | 'appleMode' | 'playlist' | 'youtubeMode' | 'youtubeList' | 'amazonMode' | 'defaultService'>

/** Explicit links select one service. Free text uses the configured default when enabled. */
export function songProvider(input: string, music: Music) {
  if (videoId(input)) return music.youtubeMode !== 'off' ? 'youtube' : undefined
  const url = URL.parse(input)
  if (url && /^https:\/\/music\.amazon\.(com|ca|co\.uk|de|fr|it|es|co\.jp|com\.au|com\.br|in|com\.mx)$/.test(url.origin) &&
    !url.username && !url.password && /^\/(albums|tracks)\/[a-z0-9]+/i.test(url.pathname)) {
    return music.amazonMode !== 'off' ? 'amazon' : undefined
  }
  if (appleId(input)) return music.appleMode !== 'off' ? 'apple' : undefined
  if (trackId(input)) return music.spotifyMode !== 'off' ? 'spotify' : undefined
  if (!input || input.length > 250 || /https?:|spotify:/i.test(input)) return
  const enabled = (['spotify', 'apple', 'youtube', 'amazon'] as const).filter(name => music[`${name}Mode`] !== 'off')
  return enabled.find(name => name === music.defaultService) ?? enabled[0]
}

/** Mention the requester without posting their search text or link in chat. */
export function songConfirmation(item: Redemption, music: Preferences) {
  if (!music.songReplies) return
  const provider = songProvider(item.user_input.trim(), music)
  if (!provider || provider === 'amazon') return
  const destination = provider === 'spotify' ? 'queue' : 'playlist'
  return `@${item.user_login || item.user_name}, your song request has been added to the ${destination}!`
}

export function songHandler(music: Music, spotify: Api | undefined, apple: AppleMusic, history: History, active: () => boolean, youtube?: Api) {
  return async (item: Redemption): Promise<Outcome> => {
    const query = item.user_input.trim()
    const provider = songProvider(query, music)
    if (!provider) return 'CANCELED'
    if (provider === 'amazon') return 'REVIEW'
    if (provider === 'youtube') {
      if (music.youtubeMode === 'manual' || !music.explicit || !youtube || !music.youtubeList) return 'REVIEW'
      return appendVideo(youtube, query, music.youtubeList, label => history.match(item.id, 'YouTube · ' + label, null), active)
    }
    if (provider === 'apple') {
      if (music.appleMode === 'manual') return 'REVIEW'
      return apple.append(query, music.playlist, music.explicit, label => history.match(item.id, 'Apple Music · ' + label, null), active)
    }
    if (music.spotifyMode === 'manual' || !spotify || !music.device) return 'REVIEW'
    return queueSong(spotify, music.device, query, track => {
      const artists = track.artists.map(artist => artist.name).join(', ')
      history.match(item.id, track.name + ' — ' + artists, track.uri.split(':')[2])
    }, music.explicit, active)
  }
}

/** Reconcile outstanding redemptions after disconnects and on EventSub notifications. */
export function songWorker(history: History, twitch: Api, broadcaster: string, reward: string, handle: ReturnType<typeof songHandler>,
  active: () => boolean, journalPath: string, added: (item: Redemption) => Promise<void>) {
  const journal = new Redemptions(journalPath)
  const params = new URLSearchParams({ broadcaster_id: broadcaster, reward_id: reward })
  const endpoint = 'channel_points/custom_rewards/redemptions?' + params
  let running = false
  return async function reconcile() {
    if (running) return
    running = true
    try {
      const pending: Redemption[] = []
      let cursor = ''
      do {
        const page = await twitch.api(endpoint + '&status=UNFULFILLED&sort=OLDEST&first=50' + (cursor ? '&after=' + encodeURIComponent(cursor) : ''))
        pending.push(...page.data)
        cursor = page.pagination?.cursor
      } while (cursor)
      for (const item of pending) {
        if (!active()) return
        try {
          history.record(item, true)
          await journal.process(item, () => handle(item), async status => {
            await twitch.api(endpoint + '&id=' + encodeURIComponent(item.id), 'PATCH', { status })
            history.status(item.id, status)
          }, () => history.status(item.id, 'REVIEW'), added)
        } catch (error) {
          console.error('Redemption pending:', item.id, error instanceof Error && error.message)
        }
      }
    } catch (error) {
      console.error('Reward sync failed:', error instanceof Error && error.message)
    } finally {
      running = false
    }
  }
}

/** Generate trusted review links locally without navigating to arbitrary viewer URLs. */
export function reviewLink(input: string, music: Music) {
  const provider = songProvider(input, music)
  const term = encodeURIComponent(input)
  let reviewUrl
  if (provider === 'spotify') reviewUrl = 'https://open.spotify.com/' + (trackId(input) ? 'track/' + trackId(input) : 'search/' + term)
  if (provider === 'youtube') reviewUrl = 'https://music.youtube.com/' + (videoId(input) ? 'watch?v=' + videoId(input) : 'search?q=' + term)
  if (provider === 'apple') reviewUrl = 'https://music.apple.com/' + (appleId(input) ? 'song/' + appleId(input) : 'us/search?term=' + term)
  if (provider === 'amazon') {
    const url = URL.parse(input)
    reviewUrl = url?.searchParams.get('trackAsin') ? 'https://music.amazon.com/search/' + encodeURIComponent(url.searchParams.get('trackAsin')!) :
      'https://music.amazon.com/search/' + term
  }
  return { provider, reviewUrl }
}
