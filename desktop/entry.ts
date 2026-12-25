import { applyUpdate } from './install.ts'

// The detached installer has no native WebView library beside it.
if (process.argv.includes('--apply-update')) {
  applyUpdate().catch(() => process.exit(1))
} else {
  void import('./main.ts')
}
