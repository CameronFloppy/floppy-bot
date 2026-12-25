import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { macIcon, windowsApp } from './icons.mjs'

/** Use the host toolchain by default. Cross-builds supply matching Node and WebviewJS binaries. */
const [target = process.platform, arch = process.arch, runtime = process.execPath, addon] = process.argv.slice(2)
const mac = target === 'darwin'
if (!['win32', 'darwin'].includes(target) || !['x64', 'arm64'].includes(arch) || Number(process.versions.node.split('.')[0]) < 26) {
  throw new Error('Use Node 26+ to build for Windows or macOS.')
}
const { version } = JSON.parse(readFileSync('package.json'))
const root = resolve('dist', target + '-' + arch)
const app = join(root, 'Floppy Bot.app')
const bin = mac ? join(app, 'Contents', 'MacOS') : root
const output = join(bin, mac ? 'Floppy Bot' : 'Floppy Bot.exe')
const main = resolve('dist', target + '-' + arch + '.cjs')
const config = main + '.json'
mkdirSync(bin, { recursive: true })
const require = createRequire(import.meta.url)
const binding = addon || require.resolve('@webviewjs/webview-' + target + '-' + arch + (mac ? '' : '-msvc'))
copyFileSync(binding, join(bin, 'webview.node'))
copyFileSync('node_modules/@webviewjs/webview/LICENSE', join(root, 'WebviewJS-LICENSE.txt'))
const license = process.argv[6] || join(dirname(runtime), mac ? '../LICENSE' : 'LICENSE')
copyFileSync(license, join(root, 'Node-LICENSE.txt'))
copyFileSync('README.md', join(root, 'README.md'))

// Keep the native library next to the executable, never extract executable code to a shared temp folder.
await build({
  define: { DESKTOP_VERSION: JSON.stringify(version), UPDATE_PUBLIC_KEY: JSON.stringify(readFileSync('desktop/update-public.pem', 'utf8')) },
  entryPoints: ['desktop/entry.ts'], bundle: true, platform: 'node', target: 'node26', outfile: main,
  plugins: [{ name: 'native-webview', setup(builder) {
    builder.onLoad({ filter: /[/\\]webview[/\\]js-bindings\.js$/ }, () => ({
      contents: "module.exports = require('node:module').createRequire(process.execPath)('./webview.node')"
    }))
  } }]
})
const files = ['apple.html', 'apple.js', 'index.html', 'help.js', 'updates.js', 'app.js', 'integrations.js', 'settings.js', 'style.css', 'twitch-smile.png']
const assets = Object.fromEntries(files.map(file => ['web/' + file, 'web/' + file]))
writeFileSync(config, JSON.stringify({ main, executable: resolve(runtime), output, assets,
  useCodeCache: false, useSnapshot: false, execArgvExtension: 'none', disableExperimentalSEAWarning: true }))
execFileSync(process.execPath, ['--build-sea', config], { stdio: 'inherit' })

if (mac) {
  chmodSync(output, 0o755)
  const resources = join(app, 'Contents', 'Resources')
  mkdirSync(resources, { recursive: true })
  writeFileSync(join(resources, 'FloppyBot.icns'), await macIcon())
  writeFileSync(join(app, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Floppy Bot</string>
<key>CFBundleName</key><string>Floppy Bot</string>
<key>CFBundleIconFile</key><string>FloppyBot.icns</string>
<key>CFBundleIdentifier</key><string>com.seriouslyfloppy.floppybot</string>
<key>CFBundleVersion</key><string>${version}</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>`)
  if (process.platform === 'darwin') {
    execFileSync('codesign', ['--force', '--sign', '-', join(bin, 'webview.node')])
    execFileSync('codesign', ['--force', '--sign', '-', app])
  } else execFileSync('rcodesign', ['sign', app], { stdio: 'inherit' })
} else {
  writeFileSync(output, await windowsApp(readFileSync(output), version))
}
console.log('Built', root)
