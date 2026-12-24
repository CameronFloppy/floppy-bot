import type { Account } from './auth.ts'

/** Only accept a video ID from a known YouTube host. Never request viewer-provided URLs. */
export function videoId(input: string) {
  const url = URL.parse(input)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return
  const id = url.hostname === 'youtu.be' ? url.pathname.slice(1) :
    ['music.youtube.com', 'youtube.com', 'www.youtube.com'].includes(url.hostname) && url.pathname === '/watch'
      ? url.searchParams.get('v') : undefined
  return id && /^[\w-]{11}$/.test(id) ? id : undefined
}

/** YouTube Data API inserts playlist metadata. It has no reliable clean-lyrics flag. */
export async function appendVideo(api: Pick<Account, 'api'>, input: string, playlistId: string, match: (label: string) => void, active: () => boolean) {
  try {
    const id = videoId(input) ?? (await api.api('search?' + new URLSearchParams({
      part: 'snippet', type: 'video', videoCategoryId: '10', q: input, maxResults: '1'
    }))).items[0]?.id?.videoId
    if (!id) return 'CANCELED'
    const video = (await api.api('videos?part=snippet,status&id=' + encodeURIComponent(id))).items[0]
    if (!video || video.snippet.categoryId !== '10' || video.status.privacyStatus !== 'public') return 'CANCELED'
    match(video.snippet.title)
    if (!active()) return 'REVIEW'
    await api.api('playlistItems?part=snippet', 'POST', {
      snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId: id } }
    })
    return 'FULFILLED'
  } catch { return 'REVIEW' }
}
