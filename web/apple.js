/** Keep MusicKit on its own temporary origin and consume the launch ticket before loading Apple code. */
const message = document.querySelector('p')
const button = document.querySelector('button')
async function post(path, data) {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
  if (!response.ok) throw new Error()
  return response
}
async function connect() {
  const ticket = location.hash.slice(1)
  history.replaceState(null, '', '/')
  const { web } = await (await post('/begin', { ticket })).json()
  const script = document.createElement('script')
  script.src = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js'
  await new Promise((resolve, reject) => {
    document.addEventListener('musickitloaded', resolve, { once: true })
    script.onerror = reject
    document.head.append(script)
  })
  await MusicKit.configure({ developerToken: web, app: { name: 'Floppy Bot', build: '1' } })
  message.textContent = 'Allow access to select a library playlist for song requests. You can close this tab to cancel.'
  button.hidden = false
  button.onclick = async () => {
    button.disabled = true
    try {
      const user = await MusicKit.getInstance().authorize()
      await post('/finish', { user })
      button.hidden = true
      message.textContent = 'Connected. Return to Floppy Bot and select a playlist.'
    } catch {
      button.disabled = false
      message.textContent = 'Sign-in did not finish. Allow pop-ups and try again, or restart setup in Floppy Bot.'
    }
  }
}
connect().catch(() => { message.textContent = 'Could not open Apple Music. Check your credentials and restart setup in Floppy Bot.' })
