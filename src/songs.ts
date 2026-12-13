import { DatabaseSync } from 'node:sqlite'
import { HttpError, type Account } from './auth.ts'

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
  async process(item: Redemption, queue: (query: string) => Promise<Outcome>, update: (status: string) => Promise<void>, review?: () => void) {
    const inserted = this.db.prepare("INSERT OR IGNORE INTO requests VALUES (?, 'REVIEW')").run(item.id)
    if (inserted.changes) {
      const result = await queue(item.user_input)
      this.db.prepare('UPDATE requests SET outcome = ? WHERE id = ?').run(result, item.id)
      console.log('Song redemption', item.id, result)
    }
    const row = this.db.prepare('SELECT outcome FROM requests WHERE id = ?').get(item.id)!
    if (row.outcome === 'REVIEW') {
      review?.()
      console.warn('Check Spotify and resolve manually in Twitch:', item.id)
      return
    }
    if (row.outcome === 'DONE') return
    await update(String(row.outcome))
    this.db.prepare("UPDATE requests SET outcome = 'DONE' WHERE id = ?").run(item.id)
  }
}

/** Reconcile outstanding redemptions after disconnects and on EventSub notifications. */
export function songWorker(history: History, twitch: Api, broadcaster: string, reward: string, spotify: Api, device: string, explicit: boolean, active: () => boolean) {
  const journal = new Redemptions('data/requests.sqlite')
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
          await journal.process(item, input => queueSong(spotify, device, input, track => {
            const artists = track.artists.map(artist => artist.name).join(', ')
            history.match(item.id, track.name + ' — ' + artists, track.uri.split(':')[2])
          }, explicit, active), async status => {
            await twitch.api(endpoint + '&id=' + encodeURIComponent(item.id), 'PATCH', { status })
            history.status(item.id, status)
          }, () => history.status(item.id, 'REVIEW'))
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
