import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit'
import sharp from 'sharp'

// Keep the original emote's aspect ratio and transparent edges in square OS icon slots.
function iconPng(size) {
  return sharp('web/twitch-smile.png')
    .resize(size, size, { fit: 'contain', background: 'transparent', kernel: 'nearest' })
    .ensureAlpha().png().toBuffer()
}

/** Update the final resource table. Node's original certificate cannot sign the packaged app. */
export async function windowsApp(binary, version) {
  const exe = NtExecutable.from(binary, { ignoreCert: true })
  exe.newHeader.optionalHeader.subsystem = 2 // Windows GUI, no console
  const resources = NtExecutableResource.from(exe)
  const icons = await Promise.all([16, 20, 24, 32, 40, 48, 64, 96, 128, 256].map(async size =>
    Data.RawIconItem.from(await iconPng(size), size, size, 32)))
  const groups = Resource.IconGroupEntry.fromEntries(resources.entries)
  if (!groups.length) throw new Error('Missing Windows runtime icon group')
  for (const { id, lang } of groups) {
    Resource.IconGroupEntry.replaceIconsForResource(resources.entries, id, lang, icons)
  }
  for (const info of Resource.VersionInfo.fromEntries(resources.entries)) {
    info.setFileVersion(version)
    info.setProductVersion(version)
    for (const language of info.getAllLanguagesForStringValues()) {
      info.removeStringValue(language, 'CompanyName')
      info.setStringValues(language, {
        ProductName: 'Floppy Bot', FileDescription: 'Floppy Bot', InternalName: 'Floppy Bot',
        OriginalFilename: 'Floppy Bot.exe', FileVersion: version, ProductVersion: version
      })
    }
    info.outputToResourceEntries(resources.entries)
  }
  resources.outputResource(exe, true, true)
  return Buffer.from(exe.generate())
}

/** Each modern ICNS element contains a PNG and an eight-byte type/length header. */
function icnsChunk(type, data) {
  const header = Buffer.alloc(8)
  header.write(type, 'ascii')
  header.writeUInt32BE(data.length + 8, 4)
  return Buffer.concat([header, data])
}

export async function macIcon() {
  const slots = { icp4: 16, icp5: 32, icp6: 64, ic07: 128, ic08: 256, ic09: 512, ic10: 1024 }
  const chunks = await Promise.all(Object.entries(slots).map(async ([type, size]) =>
    icnsChunk(type, await iconPng(size))))
  return icnsChunk('icns', Buffer.concat(chunks))
}
