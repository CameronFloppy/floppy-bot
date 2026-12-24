import { createPrivateKey, randomBytes, sign } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { HttpError, request } from './auth.ts'
import { readJson } from './access.ts'
import { asset } from './assets.ts'

const origin = 'http://localhost:8788'
type Grant = { developer: string, user: string, storefront: string, expires: number }

/** Sign a bounded developer token and discard the supplied key after setup. */
function developerTokens(team: string, kid: string, pem: string) {
  if (![team, kid].every(value => typeof value === 'string' && /^[A-Z0-9]{10}$/.test(value))) throw new Error()
  const key = createPrivateKey(pem)
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error()
  const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString('base64url')
  const iat = Math.floor(Date.now() / 1000)
  const token = (exp: number, web = false) => {
    const body = encode({ alg: 'ES256', kid }) + '.' + encode({ iss: team, iat, exp, ...(web ? { origin: [origin] } : {}) })
    return body + '.' + sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')
  }
  const expiry = iat + 170 * 86400
  return { web: token(iat + 600, true), developer: token(expiry), expires: expiry * 1000 }
}

/** Send credentials only to the Apple Music API and fetch metadata only. */
function appleApi(grant: Grant, path: string, data?: object) {
  return request('https://api.music.apple.com/v1/' + path, {
    method: data ? 'POST' : 'GET', redirect: 'error',
    headers: { Authorization: 'Bearer ' + grant.developer, 'Music-User-Token': grant.user, 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  })
}

export function appleId(input: string) {
  const url = URL.parse(input)
  if (!url || url.origin !== 'https://music.apple.com' || url.username || url.password) return
  const id = url.searchParams.get('i') || (/^\/[a-z]{2}\/song\//i.test(url.pathname) ? url.pathname.split('/').at(-1) : '')
  return id && /^\d{1,20}$/.test(id) ? id : undefined
}

export class AppleMusic {
  file: string
  grant?: Grant
  result = ''
  cancel?: () => void
  constructor(directory: string) {
    this.file = join(directory, 'apple.json')
    if (existsSync(this.file)) this.grant = JSON.parse(readFileSync(this.file, 'utf8'))
  }

  /** Isolate MusicKit's browser script from the dashboard origin and its authenticated API. */
  async begin(team: string, kid: string, pem: string, container: boolean, changed: () => void) {
    let tokens
    try { tokens = developerTokens(team, kid, pem) }
    catch { throw new Error('Check the Apple team ID, key ID and MusicKit private key file.') }
    const { developer, expires, web } = tokens
    this.cancel?.()
    const ticket = randomBytes(32).toString('hex')
    const browser = randomBytes(32).toString('hex')
    let used = false
    let finishing = false
    const server = createServer(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Referrer-Policy', 'no-referrer')
      res.setHeader('X-Frame-Options', 'DENY')
      if (req.headers.host !== 'localhost:8788') return void res.writeHead(403).end()
      try {
        if (req.method === 'GET' && (req.url === '/' || req.url === '/apple.js')) {
          res.writeHead(200, { 'Content-Type': req.url === '/' ? 'text/html; charset=utf-8' : 'text/javascript' })
          res.end(asset(req.url === '/' ? '/apple.html' : '/apple.js'))
          return
        }
        if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') {
          return void res.writeHead(403).end()
        }
        const input = await readJson(req, 16384)
        if (req.url === '/begin' && !used && input?.ticket === ticket) {
          used = true
          res.setHeader('Set-Cookie', 'floppy_music=' + browser + '; HttpOnly; SameSite=Strict; Path=/finish; Max-Age=600')
          res.end(JSON.stringify({ web }))
          return
        }
        if (req.url !== '/finish' || !used || finishing || !req.headers.cookie?.split(/; */).includes('floppy_music=' + browser) ||
          typeof input?.user !== 'string') return void res.writeHead(403).end()
        finishing = true
        const grant = { developer, expires, user: input.user, storefront: '' }
        const response = await appleApi(grant, 'me/storefront')
        grant.storefront = response.data[0].id
        if (this.cancel !== stop || !/^[a-z]{2}$/i.test(grant.storefront)) throw new Error()
        writeFileSync(this.file + '.tmp', JSON.stringify(grant), { mode: 0o600 })
        renameSync(this.file + '.tmp', this.file)
        this.grant = grant
        this.result = 'connected'
        changed()
        res.writeHead(204).end()
        stop()
      } catch {
        res.writeHead(400).end()
        if (finishing && this.cancel === stop) {
          this.result = 'failed'
          stop()
        }
      }
    })
    server.listen(8788, container ? '0.0.0.0' : '127.0.0.1')
    try { await once(server, 'listening') }
    catch { throw new Error('Apple Music needs local port 8788. Check for another app using that port.') }
    const stop = () => {
      clearTimeout(timer)
      server.close()
      if (this.cancel === stop) {
        this.cancel = undefined
        if (this.result === 'waiting') this.result = 'expired'
      }
    }
    const timer = setTimeout(stop, 600000)
    this.cancel = stop
    this.result = 'waiting'
    return origin + '/#' + ticket
  }

  async playlists() {
    if (!this.grant) throw new Error('Connect Apple Music first.')
    const choices: { label: string, value: string }[] = []
    for (let offset = 0; ; offset += 100) {
      const page = await appleApi(this.grant, 'me/library/playlists?limit=100&offset=' + offset)
      for (const list of page.data) {
        if (list.attributes?.canEdit) choices.push({ label: list.attributes.name, value: list.id })
      }
      if (!page.next || !page.data.length) return choices
    }
  }

  /** Append one catalog song to the selected library playlist. Never retry an uncertain write. */
  async append(input: string, playlist: string, explicit: boolean, match: (label: string) => void, active: () => boolean) {
    const grant = this.grant
    if (!grant || !playlist || grant.expires <= Date.now()) return 'REVIEW'
    const id = appleId(input)
    if (!input || input.length > 500 || (!id && /https?:|spotify:/i.test(input))) return 'CANCELED'
    try {
      const base = 'catalog/' + grant.storefront
      const song = id ? (await appleApi(grant, base + '/songs/' + id)).data[0] :
        (await appleApi(grant, base + '/search?' + new URLSearchParams({ types: 'songs', limit: '1', term: input }))).results.songs?.data[0]
      if (!song?.attributes || !/^\d+$/.test(song.id) || (!explicit && song.attributes.contentRating === 'explicit')) return 'CANCELED'
      match(song.attributes.name + ' — ' + song.attributes.artistName)
      if (!active() || grant !== this.grant) return 'REVIEW'
      await appleApi(grant, 'me/library/playlists/' + encodeURIComponent(playlist) + '/tracks',
        { data: [{ id: song.id, type: 'songs' }] })
      return 'FULFILLED'
    } catch (error) {
      return error instanceof HttpError && error.status === 404 ? 'CANCELED' : 'REVIEW'
    }
  }
}
