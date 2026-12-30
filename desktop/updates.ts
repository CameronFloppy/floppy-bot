import { createHash, verify } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const repository = 'CameronFloppy/floppy-bot'
const releases = 'https://api.github.com/repos/' + repository + '/releases?per_page=100'
const downloads = 'https://github.com/' + repository + '/releases/download/'
const day = 24 * 60 * 60 * 1000
const maxZip = 128 * 1024 * 1024

type Channel = 'stable' | 'beta'
type Release = { tag_name: string, draft: boolean, prerelease: boolean, body?: string, assets: { name: string }[] }
type Options = {
  directory: string, version: string, target: string, publicKey: string,
  install: (zip: Buffer) => Promise<void>, request?: typeof fetch, rollback?: boolean
}

// Compare numeric identifiers without converting them to potentially lossy numbers.
function compareIdentifier(a: string, b: string) {
  const numeric = /^\d+$/
  if (numeric.test(a) && numeric.test(b)) return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0)
  if (numeric.test(a) !== numeric.test(b)) return numeric.test(a) ? -1 : 1
  return a < b ? -1 : a > b ? 1 : 0
}

function parseVersion(value: string) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\w-]+(?:\.[\w-]+)*))?(?:\+[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/.exec(value)
  if (!match || value.includes('_')) return
  const pre = match[4]?.split('.') ?? []
  if (pre.some(part => /^0\d+$/.test(part))) return
  return { core: match.slice(1, 4), pre }
}

type Version = NonNullable<ReturnType<typeof parseVersion>>
function compare(a: Version, b: Version) {
  for (let i = 0; i < 3; ++i) {
    const diff = compareIdentifier(a.core[i], b.core[i])
    if (diff) return diff
  }
  if (!a.pre.length || !b.pre.length) return b.pre.length - a.pre.length
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); ++i) {
    const diff = compareIdentifier(a.pre[i], b.pre[i])
    if (diff) return diff
  }
  return a.pre.length - b.pre.length
}

/** Only use GitHub for discovery. Never follow arbitrary URLs from release metadata. */
export function latestRelease(list: Release[], channel: Channel, target: string) {
  let best: { version: Version, tag: string, file: string, notes: string, signed: boolean } | undefined
  for (const release of list) {
    if (release.draft || !release.tag_name?.startsWith('v')) continue
    const version = parseVersion(release.tag_name.slice(1))
    if (!version || (channel === 'stable' && (version.pre.length || release.prerelease))) continue
    if (best && compare(version, best.version) <= 0) continue
    const file = `Floppy-Bot-${release.tag_name.replace('+', '_')}-${target}.zip`
    const names = release.assets.map(asset => asset.name)
    if (!names.includes(file)) continue
    best = { version, tag: release.tag_name, file, notes: release.body?.slice(0, 12000) || '', signed: names.includes(file + '.sig') }
  }
  return best
}

/** Restrict redirects to GitHub's release CDN and bound even chunked responses. */
async function download(request: typeof fetch, url: string, limit: number) {
  const signal = AbortSignal.timeout(limit === maxZip ? 180000 : 20000)
  let response = await request(url, { redirect: 'manual', signal })
  if (response.status === 302 && url.startsWith(downloads)) {
    const location = new URL(response.headers.get('location') ?? '')
    if (!['https://release-assets.githubusercontent.com', 'https://objects.githubusercontent.com'].includes(location.origin)) {
      throw new Error('Unexpected download host')
    }
    response = await request(location, { redirect: 'error', signal })
  }
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) throw new Error('Download failed')
  const parts: Uint8Array[] = []
  let length = 0
  for await (const part of response.body) {
    length += part.length
    if (length > limit) throw new Error('Download too large')
    parts.push(part)
  }
  return Buffer.concat(parts)
}

/** Keep the verified bytes in this process until explicit restart consent. */
export function desktopUpdates(options: Options) {
  const { directory, version, target, publicKey, install, request = fetch } = options
  const current = parseVersion(version)!
  const path = join(directory, 'updates.json')
  let automatic = true
  let channel: Channel = 'stable'
  let checked = 0
  let latest: ReturnType<typeof latestRelease>
  let zip: Buffer | undefined
  let busy = ''
  let error = ''
  try {
    if (existsSync(path)) {
      const saved = JSON.parse(readFileSync(path, 'utf8'))
      automatic = saved.automatic === true
      if (saved.channel === 'beta') channel = 'beta'
    }
  } catch { automatic = false }

  function status() {
    const available = !!latest && compare(latest.version, current) > 0
    return { version, rollback: options.rollback, automatic, channel, checked, busy, error, available, ready: !!zip,
      latest: latest?.tag, signed: latest?.signed, notes: available ? latest?.notes : undefined }
  }

  async function check() {
    if (busy || zip) return
    busy = 'Checking GitHub…'
    error = ''
    try {
      const data = await download(request, releases, 4 * 1024 * 1024)
      latest = latestRelease(JSON.parse(data.toString()), channel, target)
      checked = Date.now()
    } catch { error = 'Could not check GitHub. Try again later.' }
    finally { busy = '' }
  }

  async function action(input: Record<string, unknown>) {
    if (busy) throw new Error('An update operation is already in progress.')
    if (input.action === 'preferences') {
      if (typeof input.automatic !== 'boolean' || (input.channel !== 'stable' && input.channel !== 'beta')) throw new Error('Invalid update settings.')
      try {
        writeFileSync(path + '.tmp', JSON.stringify({ automatic: input.automatic, channel: input.channel }), { mode: 0o600 })
        renameSync(path + '.tmp', path)
      } catch { throw new Error('Could not save update settings.') }
      if (channel !== input.channel) {
        latest = zip = undefined
        checked = 0
        error = ''
      }
      channel = input.channel
      automatic = input.automatic
      if (automatic && !checked) void check()
    } else if (input.action === 'check') {
      await check()
    } else if (input.action === 'discard') {
      zip = undefined
      error = ''
    } else if (latest?.signed && status().available && input.tag === latest.tag) {
      error = ''
      if (input.action === 'download' && !zip) {
        busy = 'Downloading and verifying…'
        const { file } = latest
        const prefix = downloads + encodeURIComponent(latest.tag) + '/' + file
        try {
          const signature = await download(request, prefix + '.sig', 64)
          const bytes = await download(request, prefix, maxZip)
          const hash = createHash('sha256').update(bytes).digest('hex')
          const message = Buffer.from([latest.tag, file, hash].join('\n'))
          if (!verify(null, message, publicKey, signature)) throw new Error('Invalid signature')
          zip = bytes
        } catch { error = 'Download or signature verification failed. No changes were made.' }
        finally { busy = '' }
      } else if (input.action === 'install' && zip && input.confirm === true) {
        busy = 'Preparing to restart…'
        try { await install(zip) }
        catch {
          busy = ''
          error = 'Cannot install here. Extract the app to a writable folder and try again.'
        }
      } else throw new Error('Download and confirm the update first.')
    } else throw new Error('Check for a signed update first.')
    return status()
  }

  function start() {
    if (automatic) void check()
    return setInterval(() => { if (automatic) void check() }, day).unref()
  }
  return { action, status, start }
}
