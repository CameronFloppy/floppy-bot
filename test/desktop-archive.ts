import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { NtExecutable, NtExecutableResource, Resource } from 'resedit'
import { extractPackage } from '../desktop/install.ts'

// Native CI only. Check the exact ZIP and installer handshake without authorizing replacement.
const target = process.platform + '-' + process.arch
const mac = process.platform === 'darwin'
const exe = mac ? 'Floppy Bot.app/Contents/MacOS/Floppy Bot' : 'Floppy Bot.exe'
const stage = mkdtempSync(resolve('dist/.floppy-update-'))
const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')
try {
  await extractPackage(readFileSync('Floppy-Bot-' + target + '.zip'), stage)
  for (const name of [exe, join(dirname(exe), 'webview.node')]) {
    assert.equal(hash(join(stage, 'next', name)), hash(join('dist', target, name)))
  }
  if (mac) {
    const contents = join(stage, 'next', 'Floppy Bot.app', 'Contents')
    assert.match(readFileSync(join(contents, 'Info.plist'), 'utf8'), /CFBundleIconFile<\/key><string>FloppyBot\.icns/)
    const icon = readFileSync(join(contents, 'Resources', 'FloppyBot.icns'))
    assert.equal(icon.toString('ascii', 0, 4), 'icns')
    assert.equal(icon.readUInt32BE(4), icon.length)
  } else {
    const binary = NtExecutable.from(readFileSync(join(stage, 'next', exe)))
    assert.equal(binary.newHeader.optionalHeader.subsystem, 2)
    const { entries } = NtExecutableResource.from(binary)
    const [group] = Resource.IconGroupEntry.fromEntries(entries)
    assert.deepEqual(group.icons.map(icon => icon.width || 256), [16, 20, 24, 32, 40, 48, 64, 96, 128, 256])
    const [info] = Resource.VersionInfo.fromEntries(entries)
    assert.equal(info.getStringValues(info.getAllLanguagesForStringValues()[0]).ProductName, 'Floppy Bot')
  }
  const path = join(stage, mac ? 'installer' : 'installer.exe')
  copyFileSync(join(stage, 'next', exe), path)
  const child = spawn(path, ['--apply-update'], {
    cwd: stage, detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  })
  try {
    const [message] = await once(child, 'message', { signal: AbortSignal.timeout(15000) })
    assert.equal(message, 'ready')
    const exit = once(child, 'exit', { signal: AbortSignal.timeout(15000) })
    child.send('cancel')
    const [code] = await exit
    assert.equal(code, 0)
  } finally {
    if (child.exitCode === null) child.kill()
  }
} finally {
  rmSync(stage, { recursive: true, force: true, maxRetries: 5 })
}
