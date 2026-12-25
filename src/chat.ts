import { DatabaseSync } from 'node:sqlite'

type Command = { name: string, response: string, enabled: boolean, builtin: boolean }

/** Store custom replies and built-in switches in the bot's persistent volume. */
export class Commands {
  db: DatabaseSync
  builtins = new Map([
    ['!help', 'List all enabled commands'],
    ['!ping', 'Pong!'],
    ['!botuptime', 'Show how long the bot has been online']
  ])
  songsEnabled: boolean

  constructor(path: string, songsEnabled: boolean) {
    this.db = new DatabaseSync(path)
    this.songsEnabled = songsEnabled
    this.builtins.set('!sr', 'Redeem Song Request with a supported track link or artist and title. Private listening only.')
    // Seed once, even if the user later deletes every command.
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='commands'").get()) {
        const refresh = this.db.prepare('UPDATE commands SET response=? WHERE name=? AND response<>?')
        for (const [name, response] of this.builtins) refresh.run(response, name, response)
      } else {
        this.db.exec('CREATE TABLE commands (name TEXT PRIMARY KEY, response TEXT NOT NULL, enabled INTEGER NOT NULL)')
        this.restoreDefaults()
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** Check storage directly because !sr can be hidden without being deleted. */
  missingDefaults() {
    const exists = this.db.prepare('SELECT 1 FROM commands WHERE name=?')
    return [...this.builtins.keys()].filter(name => !exists.get(name))
  }

  /** Restore missing defaults atomically, preserving existing switches and custom commands. */
  restoreDefaults() {
    const rows = [...this.builtins]
    const values = rows.map(() => '(?, ?, 1)').join(', ')
    this.db.prepare(`INSERT INTO commands (name, response, enabled) VALUES ${values} ON CONFLICT(name) DO NOTHING`).run(...rows.flat())
  }

  /** Return commands available for this configuration. */
  list(): Command[] {
    return this.db.prepare('SELECT * FROM commands ORDER BY name').all()
      .filter(row => this.songsEnabled || row.name !== '!sr')
      .map(row => ({ name: String(row.name), response: String(row.response),
        enabled: Boolean(row.enabled), builtin: this.builtins.has(String(row.name)) }))
  }

  /** Validate input and allow only the enabled flag to change for built-ins. */
  save(input: Partial<Command>, original?: string) {
    const name = typeof input.name === 'string' ? input.name.trim().toLowerCase() : ''
    const response = typeof input.response === 'string' ? input.response.trim() : ''
    if (!/^![a-z0-9_]{1,30}$/.test(name)) throw new Error('Use ! followed by 1–30 letters, digits or underscores.')
    if (!response || response.length > 400 || /[\r\n]/.test(response) || typeof input.enabled !== 'boolean') {
      throw new Error('Enter a single line of 1–400 characters.')
    }
    if (response.startsWith('!')) throw new Error('Replies cannot start with a command.')
    if (original && this.builtins.has(original) && (name !== original || response !== this.builtins.get(original))) {
      throw new Error('Built-in command names and replies cannot be edited.')
    }
    if (name !== original && this.builtins.has(name)) {
      throw new Error('That name is reserved. Restore it in Settings → Built-in commands.')
    }
    if (name !== original && this.db.prepare('SELECT 1 FROM commands WHERE name=?').get(name)) {
      throw new Error('That command already exists.')
    }
    const enabled = Number(input.enabled)
    if (!original) this.db.prepare('INSERT INTO commands VALUES (?, ?, ?)').run(name, response, enabled)
    else if (!this.db.prepare('UPDATE commands SET name=?, response=?, enabled=? WHERE name=?').run(name, response, enabled, original).changes) {
      throw new Error('Command no longer exists.')
    }
  }

  /** A missing built-in stays deleted until explicitly restored. */
  remove(name: string) {
    if (!this.db.prepare('DELETE FROM commands WHERE name=?').run(name).changes) throw new Error('Command no longer exists.')
  }
}

/** Match whole commands and apply per-viewer and channel-wide cooldowns. */
export function createChatHandler(commands: Commands, started = Date.now(), cooldowns = () => ({ globalCooldown: 2, userCooldown: 10 })) {
  const lastCommand = new Map<string, number>()
  let lastReply = -Infinity
  return function reply(user: string, text: string, now = Date.now()) {
    const trigger = text.trim().split(/\s+/)[0].toLowerCase()
    const { globalCooldown, userCooldown } = cooldowns()
    if (!trigger.startsWith('!') || now - lastReply < globalCooldown * 1000 || now - (lastCommand.get(user) ?? -Infinity) < userCooldown * 1000) return
    const active = commands.list().filter(command => command.enabled)
    const command = active.find(command => command.name === trigger)
    if (!command) return
    for (const [id, time] of lastCommand) if (now - time >= userCooldown * 1000) lastCommand.delete(id)
    lastCommand.set(user, now)
    lastReply = now
    if (trigger === '!help') return ('Commands: ' + active.map(item => item.name).join(', ')).slice(0, 490)
    if (trigger === '!botuptime') return 'Bot online for ' + Math.floor((now - started) / 60000) + ' minutes.'
    return command.response.replaceAll('{user}', () => user).slice(0, 490)
  }
}
