import { Application } from '@webviewjs/webview'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { asset } from '../src/assets.ts'
import { startBot } from '../src/bot.ts'
import { desktopAccess } from '../src/desktop-access.ts'
import { isSea } from 'node:sea'
import { desktopUpdates } from './updates.ts'
import { cleanupInstaller, installUpdate } from './install.ts'
import { Settings } from '../src/settings.ts'

declare const DESKTOP_VERSION: string
declare const UPDATE_PUBLIC_KEY: string

const mac = process.platform === 'darwin'
const origin = 'http://127.0.0.1:8787'
const smoke = process.argv.includes('--smoke-test')
const directory = smoke ? mkdtempSync(join(tmpdir(), 'floppy-test-')) : join(mac ? join(homedir(), 'Library', 'Application Support') :
  process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Floppy Bot')
const external = new Set(['dev.twitch.tv', 'www.twitch.tv', 'developer.spotify.com', 'open.spotify.com', 'music.apple.com', 'developer.apple.com', 'console.cloud.google.com', 'music.youtube.com', 'music.amazon.com'])

/** Launch fixed OAuth handoffs and allowlisted links outside the trusted dashboard. */
async function openBrowser(url: string) {
  if (mac) await promisify(execFile)('/usr/bin/open', [url])
  else await promisify(execFile)(join(process.env.SystemRoot!, 'System32', 'rundll32.exe'),
    ['url.dll,FileProtocolHandler', url], { windowsHide: true })
}

process.umask(0o077)
process.env.WEBVIEW2_USER_DATA_FOLDER = join(directory, 'WebView2')
const app = new Application()
if (mac) app.setMenu({ items: [
  { label: 'Floppy Bot', submenu: { items: [{ role: 'hide' }, { role: 'quit' }] } },
  { label: 'Edit', submenu: { items: ['undo', 'redo', 'cut', 'copy', 'paste', 'selectall'].map(role => ({ role })) } }
] })
const window = app.createBrowserWindow({ title: 'Floppy Bot', width: 1080, height: 780, logical: true })
const icon = asset('/twitch-smile.png')
if (mac) app.setDockIcon(icon)
if (process.platform === 'win32') {
  window.setWindowIcon(icon)
  window.setTaskbarIcon(icon)
}
const view = window.createWebview({
  incognito: true, enableDevtools: false, enableDragRegionHelpers: false,
  navigationHandler(url) {
    const target = URL.parse(url ?? '')
    return url === 'about:blank' || (target?.origin === origin && target.pathname === '/')
  },
  newWindowHandler: () => false
})
view.on('new-window', ({ url }) => {
  const target = URL.parse(url ?? '')
  if (target?.protocol === 'https:' && external.has(target.host) && !target.username && !target.password) {
    void openBrowser(target.href).catch(() => view.evaluateScript("alert('Could not open your browser.')"))
  }
})
app.on('application-close-requested', () => {
  app.exit()
  setImmediate(() => process.exit(smoke ? 1 : 0))
})
// Native CI must reach the authenticated, rendered first-run screen without any live accounts.
if (smoke) {
  setTimeout(() => process.exit(1), 30000)
  view.onIpcMessage(({ body }) => {
    if (body.toString() === 'ready') setImmediate(() => process.exit(0))
  })
  view.on('page-load-finished', () => {
    view.evaluateScript("setInterval(() => { if (document.body.classList.contains('onboarding') && document.querySelector('header img')?.naturalWidth) window.ipc.postMessage('ready') }, 200)")
  })
}
app.run({ interval: 33 })

/** Keep the dashboard and the bot in a single process for the lifetime of the window. */
async function launch() {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const settings = new Settings(smoke, directory)
  const updates = isSea() && !smoke ? desktopUpdates({
    directory, version: DESKTOP_VERSION, target: process.platform + '-' + process.arch,
    publicKey: UPDATE_PUBLIC_KEY, install: installUpdate, rollback: process.argv.includes('--rolled-back')
  }) : undefined
  const access = desktopAccess(settings, openBrowser, updates)
  await startBot(settings, access)
  updates?.start()
  const updated = process.argv.findIndex(value => ['--updated', '--rolled-back'].includes(value))
  if (updates && updated >= 0) {
    setTimeout(() => { void cleanupInstaller(process.argv[updated + 1]).catch(() => {}) }, 5000)
  }
  view.loadUrlWithHeaders(origin + '/', [{ key: 'X-Floppy-Launch', value: access.launch }])
}

launch().catch(error => {
  if (smoke) process.exit(1)
  const message = error.code === 'EADDRINUSE'
    ? 'Port 8787 is busy. Close any other Floppy Bot window or SSH tunnel using that port and reopen the app.'
    : 'Check that your Floppy Bot data folder is accessible, then reopen the app.'
  view.loadHtml('<body style="background:#101016;color:white;font:18px system-ui;padding:48px"><h1>Floppy Bot could not start</h1>' + message)
})
