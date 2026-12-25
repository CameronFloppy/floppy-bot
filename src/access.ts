import { asset } from './assets.ts'
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { promisify } from 'node:util'

const derive = promisify(scrypt)
const digest = (value: string) => createHash('sha256').update(value).digest()
type StoredPassword = { salt: string, hash: string }
export type Access = (req: IncomingMessage, res: ServerResponse) => Promise<boolean>

/** Generate a short-lived code only in an interactive operator session, never in service logs. */
export function issueSetupCode(directory: string) {
  if (process.env.ADMIN_PASSWORD?.trim() || existsSync(join(directory, 'admin.json'))) {
    throw new Error('The administrator password is already set.')
  }
  const code = randomBytes(8).toString('hex')
  writeFileSync(join(directory, 'setup.json'), JSON.stringify({
    hash: digest(code).toString('hex'), expires: Date.now() + 600000
  }), { mode: 0o600 })
  return code
}

/** Authenticate configured servers as before. Cache only a digest after verifying a saved password. */
export function serverAccess(directory: string, password: string | undefined, ready: () => void | Promise<void>) {
  const file = join(directory, 'admin.json')
  const setup = join(directory, 'setup.json')
  const basic = (value: string) => 'Basic ' + Buffer.from('admin:' + value).toString('base64')
  if (password && password.length < 16) throw new Error('ADMIN_PASSWORD must be at least 16 characters')
  let expected = password ? digest(basic(password)) : undefined
  let saved: StoredPassword | undefined
  if (!password && existsSync(file)) saved = JSON.parse(readFileSync(file, 'utf8'))
  let busy = false
  const setupAssets = new Map([
    ['/', 'text/html; charset=utf-8'], ['/style.css', 'text/css; charset=utf-8'],
    ['/initialize.js', 'text/javascript; charset=utf-8'], ['/help.js', 'text/javascript; charset=utf-8'],
    ['/twitch-smile.png', 'image/png']
  ])

  async function authorize(req: IncomingMessage, res: ServerResponse) {
    if (!expected && !saved) {
      if (!/^(localhost|127\.0\.0\.1):\d+$/.test(req.headers.host ?? '')) {
        res.writeHead(403).end()
        return false
      }
      const path = req.url ?? ''
      const mime = setupAssets.get(path)
      if (req.method === 'GET' && mime) {
        res.writeHead(200, { 'Content-Type': mime })
        res.end(asset(path === '/' ? '/initialize.html' : path))
        return false
      }
      if (req.method !== 'POST' || req.url !== '/initialize' || busy ||
        req.headers.origin !== 'http://' + req.headers.host || req.headers['content-type'] !== 'application/json') {
        res.writeHead(403).end()
        return false
      }
      const input = await readJson(req)
      if (typeof input?.password !== 'string' || !/^[\x21-\x7e]{16,128}$/.test(input.password) ||
        typeof input.code !== 'string' || !existsSync(setup) || existsSync(file) || busy) {
        res.writeHead(400).end()
        return false
      }
      const proof = JSON.parse(readFileSync(setup, 'utf8'))
      if (!(proof.expires > Date.now()) || !timingSafeEqual(digest(input.code), Buffer.from(proof.hash, 'hex'))) {
        res.writeHead(403).end()
        return false
      }
      busy = true
      try {
        const salt = randomBytes(16).toString('hex')
        const hash = await derive(input.password, salt, 64) as Buffer
        if (JSON.parse(readFileSync(setup, 'utf8')).hash !== proof.hash) throw new Error('Code replaced')
        writeFileSync(file, JSON.stringify({ salt, hash: hash.toString('hex') }), { mode: 0o600, flag: 'wx' })
        expected = digest(basic(input.password))
        unlinkSync(setup)
        await ready()
        res.writeHead(204).end()
      } finally { busy = false }
      return false
    }
    const header = req.headers.authorization ?? ''
    if (expected && timingSafeEqual(digest(header), expected)) return true
    if (!expected && saved && !busy && header.startsWith('Basic ')) {
      const value = Buffer.from(header.slice(6), 'base64').toString()
      if (value.startsWith('admin:')) {
        busy = true
        try {
          const hash = await derive(value.slice(6), saved.salt, 64) as Buffer
          if (timingSafeEqual(hash, Buffer.from(saved.hash, 'hex'))) {
            expected = digest(header)
            return true
          }
        } finally { busy = false }
      }
    }
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Floppy Bot", charset="UTF-8"' }).end()
    return false
  }
  return { authorize, configured: Boolean(expected || saved) }
}

/** Limit the size of setup requests, including those made before authentication. */
export async function readJson(req: IncomingMessage, limit = 4096) {
  let body = ''
  req.setEncoding('utf8')
  for await (const chunk of req) {
    body += chunk
    if (body.length > limit) return
  }
  try { return JSON.parse(body) } catch { return }
}
