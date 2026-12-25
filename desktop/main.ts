import { Application } from '@webviewjs/webview'
import { execFile } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync } from 'node:fs'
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
const windowsSmoke = smoke && process.platform === 'win32'
const directory = smoke ? mkdtempSync(join(tmpdir(), 'floppy-test-')) : join(mac ? join(homedir(), 'Library', 'Application Support') :
  process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Floppy Bot')
const external = new Set(['dev.twitch.tv', 'www.twitch.tv', 'developer.spotify.com', 'open.spotify.com', 'music.apple.com', 'developer.apple.com', 'console.cloud.google.com', 'music.youtube.com', 'music.amazon.com'])

/** Launch fixed OAuth handoffs and allowlisted links outside the trusted dashboard. */
async function openBrowser(url: string) {
  if (mac) await promisify(execFile)('/usr/bin/open', [url])
  else await promisify(execFile)(join(process.env.SystemRoot!, 'System32', 'rundll32.exe'),
    ['url.dll,FileProtocolHandler', url], { windowsHide: true })
}

// A packaged Windows GUI has no console. Keep fixed milestones even if native startup blocks.
function smokeStep(message: string) {
  if (windowsSmoke && process.env.RUNNER_TEMP) {
    appendFileSync(join(process.env.RUNNER_TEMP, 'floppy-smoke.log'), `${new Date().toISOString()} ${message}\n`)
  }
}

process.umask(0o077)
process.env.WEBVIEW2_USER_DATA_FOLDER = join(directory, 'WebView2')
smokeStep('Creating application')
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
smokeStep('Creating webview')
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
  if (smoke) return finishSmoke(1)
  app.exit()
  setImmediate(() => process.exit(0))
})

// Let the native event pump finish the IPC callback before disposing the window.
function finishSmoke(code: number) {
  setImmediate(() => {
    smokeStep('Closing application')
    app.exit()
    smokeStep('Exiting with code ' + code)
    process.exit(code)
  })
}

// Native CI must reach the authenticated, rendered first-run screen without any live accounts.
if (smoke) {
  smokeStep('Webview created')
  const timeout = setTimeout(() => finishSmoke(1), 30000)
  view.onIpcMessage(({ body }) => {
    if (body.toString() !== 'ready') return
    clearTimeout(timeout)
    smokeStep('Setup rendered')
    finishSmoke(0)
  })
  view.on('page-load-finished', () => {
    smokeStep('Page loaded')
    view.evaluateScript("setInterval(() => { if (document.body.classList.contains('onboarding') && document.querySelector('header img')?.naturalWidth) window.ipc.postMessage('ready') }, 200)")
  })
}

// On unattended Windows runners the native message loop can wait for a paint
// event and block Node's dashboard and timeout. Queue one before each pump.
if (windowsSmoke) {
  const timer = setInterval(() => {
    window.requestRedraw()
    if (!app.pumpEvents()) clearInterval(timer)
  }, 33)
} else {
  app.run({ interval: 33 })
}

/** Keep the dashboard and the bot in a single process for the lifetime of the window. */
async function launch() {
  if (windowsSmoke) {
    await app.whenReady({ autoRun: false })
    smokeStep('Application ready')
  }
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
  smokeStep('Requested dashboard')
}

launch().catch(error => {
  if (smoke) return finishSmoke(1)
  const message = error.code === 'EADDRINUSE'
    ? 'Port 8787 is busy. Close any other Floppy Bot window or SSH tunnel using that port and reopen the app.'
    : 'Check that your Floppy Bot data folder is accessible, then reopen the app.'
  view.loadHtml('<body style="background:#101016;color:white;font:18px system-ui;padding:48px"><h1>Floppy Bot could not start</h1>' + message)
})
