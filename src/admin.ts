import { setupApi } from './setup-api.ts'
import type { Settings } from './settings.ts'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { timingSafeEqual } from 'node:crypto'
import type { Controls } from './rewards.ts'
import type { History } from './history.ts'
import type { Commands } from './chat.ts'

/** Serve only the dashboard assets and authenticated, same-origin command edits. */
export function dashboard(commands: Commands, history: History, password: string, online: () => boolean, settings: Settings, getControls: () => Controls | undefined = () => undefined) {
  if (password.length < 16) throw new Error('ADMIN_PASSWORD must be at least 16 characters')
  const expected = Buffer.from('Basic ' + Buffer.from('admin:' + password).toString('base64'))
  const assets = new Map([['/', 'text/html'], ['/app.js', 'text/javascript'], ['/settings.js', 'text/javascript'], ['/style.css', 'text/css']])
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const auth = Buffer.from(req.headers.authorization ?? '')
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Floppy Bot", charset="UTF-8"' }).end()
      return
    }
    const path = req.url ?? ''
    res.setHeader('Referrer-Policy', 'no-referrer')
    if (path.startsWith('/api/setup') || path.startsWith('/auth/')) {
      try { await setupApi(req, res, settings) }
      catch { res.writeHead(500).end() }
      return
    }
    const channel = settings.broadcaster?.identity.login ?? 'Offline'
    const controls = getControls()
    const mime = assets.get(path)
    if (req.method === 'GET' && mime) {
      res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8' })
      res.end(readFileSync('web' + (path === '/' ? '/index.html' : path)))
      return
    }
    res.setHeader('Content-Type', 'application/json')
    const match = /^\/api\/commands(?:\/(![a-z0-9_]{1,30}))?$/.exec(path)
    const redemption = /^\/api\/redemptions\/([a-zA-Z0-9-]+)$/.exec(path)
    if (!match && !(redemption && req.method === 'PATCH')) return void res.writeHead(404).end()
    try {
      if (req.method !== 'GET') {
        if (req.headers['content-type'] !== 'application/json' || req.headers.origin !== 'http://' + req.headers.host) {
          return void res.writeHead(403).end()
        }
        let body = ''
        req.setEncoding('utf8')
        for await (const chunk of req) {
          body += chunk
          if (body.length > 4096) return void res.writeHead(413).end()
        }
        if (redemption && controls) {
          await controls.resolve(redemption[1], JSON.parse(body).status)
          res.end(JSON.stringify({ ok: true }))
          return
        }
        const name = match?.[1]
        if (req.method === 'DELETE' && name) commands.remove(name)
        else if ((req.method === 'POST' && !name) || (req.method === 'PUT' && name)) commands.save(JSON.parse(body), name)
        else return void res.writeHead(405).end()
      }
      const entries = (songs: boolean) => history.recent(songs).map(row => ({
        ...row, manageable: controls?.canManage(String(row.rewardId)) &&
          (row.status === 'REVIEW' || (!songs && row.status === 'UNFULFILLED'))
      }))
      res.end(JSON.stringify({ channel, online: online(), commands: commands.list(), songs: entries(true), rewards: entries(false) }))
    } catch (error) {
      res.writeHead(400).end(JSON.stringify({ error: error instanceof Error ? error.message : 'Invalid command' }))
    }
  })
}
