import { DatabaseSync } from 'node:sqlite'

export type Redemption = {
  id: string, user_name: string, user_login?: string, user_input: string, redeemed_at: string,
  status: string, reward: { id: string, title: string, cost: number }
}

/** Keep a local record of custom rewards observed through EventSub or recovered from Twitch. */
export class History {
  db: DatabaseSync
  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(`CREATE TABLE IF NOT EXISTS history (
      id TEXT PRIMARY KEY, rewardId TEXT, song INTEGER, viewer TEXT, input TEXT, redeemed TEXT,
      title TEXT, cost INTEGER, status TEXT, track TEXT, spotifyId TEXT
    );
    CREATE INDEX IF NOT EXISTS recent ON history(song, redeemed DESC)`)
  }

  /** Never let a delayed add notification overwrite a terminal status. */
  record(item: Redemption, song: boolean) {
    const inserted = this.db.prepare(`INSERT OR IGNORE INTO history (id,rewardId,song,viewer,input,redeemed,title,cost,status)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(
      item.id, item.reward.id, Number(song), item.user_name, song ? item.user_input : '', item.redeemed_at,
      item.reward.title, item.reward.cost, item.status.toUpperCase())
    const status = item.status.toUpperCase()
    if (!inserted.changes && (status === 'FULFILLED' || status === 'CANCELED')) {
      this.db.prepare('UPDATE history SET status=? WHERE id=?').run(status, item.id)
    }
    return Boolean(inserted.changes)
  }

  /** Save the matching song separately from the viewer's original query. */
  match(id: string, title: string, spotifyId: string | null) {
    this.db.prepare('UPDATE history SET track=?, spotifyId=? WHERE id=?').run(title, spotifyId, id)
  }

  /** Record the local outcome while waiting for the Twitch update event. */
  status(id: string, status: string) {
    this.db.prepare("UPDATE history SET status=? WHERE id=? AND status NOT IN ('FULFILLED','CANCELED')").run(status, id)
  }

  /** Do not race automatic song fulfillment or reopen completed requests. */
  pending(id: string) {
    return this.db.prepare("SELECT rewardId FROM history WHERE id=? AND ((song=0 AND status='UNFULFILLED') OR status='REVIEW')").get(id)
  }

  /** Keep accepted actions separate from manual requests during Twitch outages. */
  accepted() {
    return this.db.prepare("SELECT id,rewardId FROM history WHERE song=0 AND status='ACCEPTED'").all()
  }

  /** Limit dashboard payloads to the latest 100 entries per view. */
  recent(songs: boolean) {
    return this.db.prepare('SELECT * FROM history WHERE song=? ORDER BY redeemed DESC LIMIT 100').all(Number(songs))
  }
}
