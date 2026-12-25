import { createHash, sign, verify } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'

// Run only in the release job. Bind each signature to its version and platform.
const [tag, ...assets] = process.argv.slice(2)
if (tag !== 'v' + JSON.parse(readFileSync('package.json')).version || !assets.length) {
  throw new Error('Check the release tag and assets.')
}
const key = process.env.UPDATE_SIGNING_KEY
if (!key) throw new Error('Set the UPDATE_SIGNING_KEY repository secret to sign desktop updates.')
for (const file of assets) {
  const hash = createHash('sha256').update(readFileSync(file)).digest('hex')
  const message = Buffer.from([tag, basename(file), hash].join('\n'))
  const signature = sign(null, message, key)
  if (!verify(null, message, readFileSync('desktop/update-public.pem'), signature)) {
    throw new Error('Signing key does not match the desktop public key.')
  }
  writeFileSync(file + '.sig', signature, { flag: 'wx' })
}
