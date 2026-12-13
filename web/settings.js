/** Manage setup independently from the command polling loop so edits stay in place. */
async function setupRequest(action = '', values) {
  const response = await fetch('/api/setup' + action, values ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values)
  } : {})
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || 'Unable to update settings.')
  return data
}

const setup = document.querySelector('#settings')
const preferences = document.querySelector('#preferences')
const notice = document.querySelector('#setupNotice')
let currentSettings
const results = {
  connected: 'Account connected. Check the account names below.',
  expired: 'Sign-in expired or opened in a different browser. Please try again.',
  cancelled: 'Sign-in cancelled. Your previous account is unchanged.',
  same: 'You selected the broadcaster. Choose another Twitch account or use the broadcaster for chat.',
  failed: 'Sign-in failed. Check the app keys, redirect address and permissions, then try again.'
}

/** Keep success and error messages near the action that triggered them. */
function notifySetup(message, error = false) {
  notice.textContent = message
  notice.className = error ? 'canceled' : 'success'
  notice.scrollIntoView({ block: 'nearest' })
}

/** Show only account names and connection state. Secrets are write-only. */
function showSettings(data) {
  currentSettings = data
  const { broadcaster, bot, chat, spotify, preview } = data
  document.querySelector('#mode').textContent = preview
    ? 'Preview mode · Sign-ins are saved here. Chat and rewards stay offline.'
    : 'Live mode · Connecting a channel or saving settings can start chat and rewards.'
  document.querySelector('#identity').textContent = broadcaster ? '@' + broadcaster : 'No channel connected'
  document.querySelector('#sender').textContent = chat ? 'Replies as @' + chat : 'No chat sender selected'
  document.querySelector('#musicAccount').textContent = data.spotifyRenewal
    ? 'Connected · Renew by ' + new Date(data.spotifyRenewal).toLocaleDateString()
    : spotify ? 'Spotify connected' : 'Spotify is optional'
  document.querySelector('#setupWarning').textContent = data.message || (data.needsRewards
    ? 'Sign in as the broadcaster again to grant Channel Points permissions.' : '')
  for (const provider of ['twitch', 'spotify']) {
    const panel = document.querySelector('#' + provider + 'App')
    const configured = data[provider + 'Configured']
    panel.open = !configured
    panel.querySelector('summary').textContent = configured ? 'App registered · View redirect address' : 'Register your app'
    panel.querySelector('form').hidden = Boolean(provider === 'twitch' ? broadcaster || bot : spotify)
    panel.querySelector('code').textContent = data.callbacks[provider]
  }
  for (const button of setup.querySelectorAll('[data-role]')) {
    const role = button.dataset.role
    const provider = role === 'spotify' ? 'spotify' : 'twitch'
    button.disabled = !data[provider + 'Configured']
    if (role === 'bot') button.textContent = bot ? 'Switch bot · @' + bot : 'Connect separate bot'
    if (role === 'broadcaster') button.textContent = broadcaster ? 'Switch or renew channel' : 'Sign in with Twitch'
    if (role === 'spotify') button.textContent = spotify ? 'Switch Spotify account' : 'Sign in with Spotify'
  }
  for (const [name, value] of Object.entries(data.preferences)) {
    const field = preferences.elements.namedItem(name)
    if (field.type === 'checkbox') field.checked = value
    else field.value = value
  }
  document.querySelector('#chooseDevices').disabled = !spotify
  document.querySelector('#chooseRewards').disabled = !broadcaster || !data.preferences.rewards || data.needsRewards
}

/** Open settings after the provider redirects back, then clear the one-time result. */
async function openSettings() {
  const result = location.hash.split('/')[1]
  history.replaceState(null, '', '/#settings')
  notice.textContent = ''
  try {
    showSettings(await setupRequest())
    if (results[result]) notifySetup(results[result], result !== 'connected')
  } catch (error) { notifySetup(error.message, true) }
}

/** Submit app keys once and clear the form before navigating anywhere. */
for (const form of document.querySelectorAll('[data-provider]')) {
  form.onsubmit = async event => {
    event.preventDefault()
    const provider = form.dataset.provider
    try {
      const data = await setupRequest('/app', { provider, client: form.elements.client.value.trim(), secret: form.elements.secret.value.trim() })
      form.reset()
      showSettings(data)
      notifySetup('App saved. You can now sign in.')
    } catch (error) { notifySetup(error.message, true) }
  }
}

/** Start on the provider's registered loopback host so the browser returns its OAuth cookie. */
for (const button of setup.querySelectorAll('[data-role]')) {
  button.onclick = async () => {
    const role = button.dataset.role
    const provider = role === 'spotify' ? 'spotify' : 'twitch'
    const origin = new URL(currentSettings.callbacks[provider]).origin
    if (origin !== location.origin) {
      if (confirm('Open ' + origin + ' for this provider? Sign in to the dashboard again if prompted, then click the sign-in button there.')) {
        location.assign(origin + '/#settings')
      }
      return
    }
    try {
      const { url } = await setupRequest('/login', { role })
      location.assign(url)
    } catch (error) { notifySetup(error.message, true) }
  }
}

/** Fill a picker on demand without overwriting the current selection. */
for (const button of setup.querySelectorAll('[data-kind]')) {
  button.onclick = async () => {
    try {
      const entries = await setupRequest('/choices', { kind: button.dataset.kind })
      const field = preferences.elements.namedItem(button.dataset.field)
      const picker = document.querySelector('#' + button.dataset.kind + 'Picker')
      picker.replaceChildren(new Option('Choose an option', ''), ...entries.map(item => new Option(item.label, item.value)))
      picker.hidden = !entries.length
      picker.onchange = () => { if (picker.value) field.value = picker.value }
      if (entries.length) picker.focus()
      else notifySetup('Nothing available. Check that Spotify is playing or create a compatible Twitch reward.')
    } catch (error) { notifySetup(error.message, true) }
  }
}

preferences.onsubmit = async event => {
  event.preventDefault()
  const values = {}
  for (const field of preferences.querySelectorAll('input')) {
    values[field.name] = field.type === 'checkbox' ? field.checked : field.type === 'number' ? field.valueAsNumber : field.value.trim()
  }
  try {
    showSettings(await setupRequest('/preferences', values))
    notifySetup('Preferences saved.')
  } catch (error) { notifySetup(error.message, true) }
}
