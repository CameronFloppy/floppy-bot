import { once } from 'node:events'
import { join } from 'node:path'
import { serverAccess } from './access.ts'
import { dashboard } from './admin.ts'
import { Commands } from './chat.ts'
import type { DesktopAccess } from './desktop-access.ts'
import { History } from './history.ts'
import { runtime } from './runtime.ts'
import type { Settings } from './settings.ts'

/** Reserve the callback port before restoring accounts so two copies cannot rotate the same grant. */
export async function startBot(settings: Settings, desktop?: DesktopAccess) {
  const container = !desktop && process.env.IN_CONTAINER === 'true'
  let live: ReturnType<typeof runtime> | undefined
  const start = async () => {
    // Interrupted external actions may already have happened. Never replay them on restart.
    history.db.exec("UPDATE history SET status='REVIEW' WHERE status='PROCESSING'")
    await settings.maintain()
    live = runtime(settings, history, commands, container)
  }
  const access = desktop ?? serverAccess(settings.directory, process.env.ADMIN_PASSWORD?.trim(), start)
  const history = new History(join(settings.directory, 'history.sqlite'))
  const commands = new Commands(join(settings.directory, 'commands.sqlite'), false)
  const server = dashboard(commands, history, access.authorize, () => live?.online() ?? false,
    settings, () => live?.controls(), desktop)
  server.listen(8787, container ? '0.0.0.0' : '127.0.0.1')
  await once(server, 'listening')
  if (!('configured' in access) || access.configured) await start()
  return server
}
