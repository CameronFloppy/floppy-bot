import { readFileSync } from 'node:fs'
import { getAsset, isSea } from 'node:sea'

/** Keep allowlisted app assets byte-for-byte identical on disk and in desktop packages. */
export function asset(path: string) {
  const file = 'web' + path
  return isSea() ? Buffer.from(getAsset(file)) : readFileSync(file)
}
