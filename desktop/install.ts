import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmod, copyFile, lstat, mkdir, mkdtemp, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const run = promisify(execFile)
const mac = process.platform === 'darwin'
const app = 'Floppy Bot.app'
const executable = mac ? join(app, 'Contents', 'MacOS', 'Floppy Bot') : 'Floppy Bot.exe'
const components = mac ? [app] : ['webview.node', executable]
const helper = mac ? 'installer' : 'installer.exe'
const stagePattern = /^\.floppy-update-[a-zA-Z0-9]{6}$/
const root = mac ? resolve(dirname(process.execPath), '../../..') : dirname(process.execPath)

// File locks can briefly outlive the exiting Windows process.
async function move(from: string, to: string) {
  for (let attempt = 0; ; attempt++) {
    try { await rename(from, to); return }
    catch (error) {
      if (attempt >= 40 || !['EBUSY', 'EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      await delay(250)
    }
  }
}

/** Replace only the app bundle or the two Windows binaries. Never replace the enclosing directory. */
export async function replaceApp(stage: string, files: string[], launch: (rollback: boolean) => Promise<void>) {
  const destination = dirname(stage)
  const previous = join(stage, 'previous')
  const next = join(stage, 'next')
  const saved: string[] = []
  const installed: string[] = []
  try {
    await mkdir(previous)
    for (const name of files) {
      await move(join(destination, name), join(previous, name))
      saved.push(name)
      await move(join(next, name), join(destination, name))
      installed.push(name)
    }
    await launch(false)
  } catch {
    // Leave the backup intact for manual recovery if the OS blocks restoration.
    for (const name of installed.reverse()) await move(join(destination, name), join(next, name))
    for (const name of saved.reverse()) await move(join(previous, name), join(destination, name))
    await launch(true)
  }
  await rm(previous, { recursive: true, force: true })
  await rm(next, { recursive: true, force: true })
}

/** Extract only a previously verified archive into a fresh, same-volume directory. */
export async function extractPackage(zip: Buffer, stage: string) {
  const archive = join(stage, 'release.zip')
  const next = join(stage, 'next')
  await mkdir(next)
  await writeFile(archive, zip, { flag: 'wx' })
  const options = { timeout: 60000, windowsHide: true }
  if (mac) {
    await run('/usr/bin/ditto', ['-x', '-k', archive, next], options)
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', join(next, app)], options)
  } else {
    await run(join(process.env.SystemRoot!, 'System32', 'tar.exe'), ['-xf', archive, '-C', next], options)
  }
  await unlink(archive)
  for (const name of [executable, join(dirname(executable), 'webview.node')]) {
    if (!(await lstat(join(next, name))).isFile()) throw new Error('Missing desktop component')
  }
}

/** Start a copy outside the app so neither the Windows executable nor its DLL is locked. */
export async function installUpdate(zip: Buffer) {
  if (join(root, executable) !== process.execPath) throw new Error('Unexpected app name')
  const stage = await mkdtemp(join(root, '.floppy-update-'))
  try {
    await extractPackage(zip, stage)
    const path = join(stage, helper)
    await copyFile(process.execPath, path)
    if (mac) await chmod(path, 0o700)
    const child = spawn(path, ['--apply-update'], {
      cwd: stage, detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc']
    })
    try {
      const [answer] = await once(child, 'message', { signal: AbortSignal.timeout(10000) })
      if (answer !== 'ready') throw new Error('Installer unavailable')
      await new Promise<void>((done, fail) => child.send('install', error => error ? fail(error) : done()))
    } catch (error) {
      child.kill()
      throw error
    }
    // Exiting closes the IPC channel, releasing the helper to perform the swap.
    setTimeout(() => process.exit(0), 250)
  } catch (error) {
    await rm(stage, { recursive: true, force: true })
    throw error
  }
}

/** The copied SEA never imports WebviewJS or opens the live profile. */
export async function applyUpdate() {
  const stage = dirname(process.execPath)
  if (!stagePattern.test(basename(stage)) || basename(process.execPath) !== helper || !process.send) {
    throw new Error('Invalid installer launch')
  }
  const command = once(process, 'message', { signal: AbortSignal.timeout(15000) })
  process.send('ready')
  if ((await command)[0] !== 'install') return
  if (process.connected) await once(process, 'disconnect', { signal: AbortSignal.timeout(15000) })
  const path = join(dirname(stage), executable)
  await replaceApp(stage, components, async rollback => {
    if (!rollback) {
      // Test the installed files with a disposable offline profile before opening any accounts.
      const test = spawn(path, ['--smoke-test'], {
        timeout: 60000, windowsHide: true, cwd: dirname(stage), stdio: 'ignore'
      })
      const [code] = await once(test, 'exit')
      if (code !== 0) throw new Error('Startup check failed')
    }
    const child = spawn(path, [rollback ? '--rolled-back' : '--updated', basename(stage)], {
      cwd: dirname(stage), detached: true, stdio: 'ignore'
    })
    await once(child, 'spawn')
    child.unref()
  })
}

/** Windows cannot remove the helper until it has exited. Never recurse into a supplied path. */
export async function cleanupInstaller(name: string) {
  if (!stagePattern.test(name)) return
  const directory = join(root, name)
  if (!(await lstat(directory)).isDirectory()) return
  await unlink(join(directory, helper))
  await rmdir(directory)
}
