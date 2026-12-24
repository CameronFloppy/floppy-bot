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
let onboarding = false
let loginTimer
let appleTimer
const services = document.querySelector('#services')
const serviceNames = { spotify: 'Spotify', apple: 'Apple Music', youtube: 'YouTube Music', amazon: 'Amazon Music' }
const modes = {}
const defaultService = services.querySelector('[name=defaultService]')
for (const [id, name] of Object.entries(serviceNames)) {
  const label = document.createElement('label')
  label.textContent = name
  const select = document.createElement('select')
  select.name = id + 'Mode'
  select.add(new Option('Off', 'off'))
  select.add(new Option('Manual review', 'manual'))
  if (id !== 'amazon') select.add(new Option(id === 'spotify' ? 'Automatic queue' : 'Automatic playlist', 'auto'))
  select.onchange = showMusic
  modes[id] = select
  label.append(select)
  document.querySelector('#serviceModes').append(label)
}

function showMusic() {
  const selected = defaultService.value || currentSettings.preferences.defaultService
  defaultService.replaceChildren()
  for (const [id, select] of Object.entries(modes)) {
    if (select.value !== 'off') defaultService.add(new Option(serviceNames[id], id))
    if (id === 'amazon') continue
    document.querySelector('#' + id + 'Target').hidden = select.value !== 'auto'
    document.querySelector('#' + id + 'Panel').hidden = onboarding || currentSettings.preferences[id + 'Mode'] !== 'auto'
  }
  if ([...defaultService.options].some(option => option.value === selected)) defaultService.value = selected
  defaultService.parentElement.hidden = defaultService.length < 2
  document.querySelector('#musicGuide').textContent = defaultService.length
    ? 'Track links choose their service. Amazon Music supports manual review. Select a song reward in Settings to start.'
    : 'Leave all services off to skip song requests.'
  document.querySelector('#channelSetup').classList.toggle('wide', !onboarding && document.querySelector('#spotifyPanel').hidden)
}

function musicValues() {
  return { ...Object.fromEntries(Object.values(modes).map(select => [select.name, select.value])),
    defaultService: defaultService.value || 'spotify' }
}

/** Reuse the account forms during the guided first launch. */
function showWelcome(data) {
  onboarding = onboarding && data.firstRun
  document.body.classList.toggle('onboarding', onboarding)
  document.querySelector('#intro').hidden = document.querySelector('#skipSetup').hidden = !onboarding
  const rewards = document.querySelector('#firstRewards')
  rewards.hidden = !onboarding || !data.twitchConfigured
  rewards.querySelector('input').checked = data.preferences.rewards
  document.querySelector(onboarding ? '#firstMusic' : '#serviceSlot').append(services)
  services.hidden = onboarding && (!data.twitchConfigured || !data.preferences.rewards)
  if (!onboarding) return
  const registered = data.twitchConfigured
  document.querySelector('#step').textContent = registered ? 'Step 2 of 2 · Channel' : 'Step 1 of 2 · Twitch app'
  document.querySelector('#welcomeTitle').textContent = registered ? 'Connect your channel' : 'Welcome to Floppy Bot'
  document.querySelector('#welcomeHelp').textContent = registered
    ? 'Sign in as the broadcaster. You can add a separate chat account and reward actions in Settings.'
    : 'Register your own Twitch app once. Your keys stay on this installation.'
  document.querySelector('#channelSetup').classList.toggle('registered', registered)
}

document.querySelector('#skipSetup').onclick = () => {
  onboarding = false
  showWelcome(currentSettings)
  selectPage(document.querySelector('[data-page=commands]'))
}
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
  showWelcome(data)
  showIntegrations(data)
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
  document.querySelector('#appleAccount').textContent = data.appleRenewal
    ? 'Renew by ' + new Date(data.appleRenewal).toLocaleDateString() : 'Connect to add songs to a library playlist.'
  document.querySelector('#youtubeAccount').textContent = data.youtube ? 'Google connected' : 'Connect to add music videos to a YouTube playlist.'
  for (const provider of ['twitch', 'spotify', 'youtube']) {
    const panel = document.querySelector('#' + provider + 'App')
    const configured = data[provider + 'Configured']
    panel.open = !configured
    panel.querySelector('summary').textContent = configured ? 'App registered · View redirect address' : 'Register your app'
    panel.querySelector('form').hidden = Boolean(provider === 'twitch' ? broadcaster || bot : data[provider])
    panel.querySelector('code').textContent = data.callbacks[provider]
  }
  for (const button of setup.querySelectorAll('[data-role]')) {
    const role = button.dataset.role
    const provider = ['spotify', 'youtube'].includes(role) ? role : 'twitch'
    button.disabled = !data[provider + 'Configured']
    if (role === 'youtube') button.textContent = data.youtube ? 'Switch Google account' : 'Sign in with Google'
    if (role === 'bot') button.textContent = bot ? 'Switch bot · @' + bot : 'Connect separate bot'
    if (role === 'broadcaster') button.textContent = broadcaster ? 'Switch or renew channel' : 'Sign in with Twitch'
    if (role === 'spotify') button.textContent = spotify ? 'Switch Spotify account' : 'Sign in with Spotify'
  }
  for (const [name, value] of Object.entries(data.preferences)) {
    const field = preferences.elements.namedItem(name)
    if (!field || field.tagName === 'SELECT') continue
    if (field.type === 'checkbox') field.checked = value
    else field.value = value
  }
  for (const [id, select] of Object.entries(modes)) select.value = data.preferences[id + 'Mode']
  defaultService.replaceChildren()
  showMusic()
  document.querySelector('#choosePlaylists').disabled = !data.appleRenewal
  document.querySelector('#chooseYoutube').disabled = !data.youtube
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
    const provider = ['spotify', 'youtube'].includes(role) ? role : 'twitch'
    const origin = new URL(currentSettings.callbacks[provider]).origin
    if (!onboarding && !currentSettings.desktop && origin !== location.origin) {
      if (confirm('Open ' + origin + ' for this provider? Sign in to the dashboard again if prompted, then click the sign-in button there.')) {
        location.assign(origin + '/#settings')
      }
      return
    }
    try {
      if (onboarding) {
        const rewards = document.querySelector('#firstRewards input').checked
        showSettings(await setupRequest('/preferences', { ...currentSettings.preferences, ...musicValues(), rewards }))
      }
      if (!currentSettings.desktop && origin !== location.origin) {
        location.assign(origin + '/#settings')
        return
      }
      const { url, waiting } = await setupRequest('/login', { role })
      if (!waiting) return location.assign(url)
      notifySetup('Finish signing in in your browser, then return here.')
      clearTimeout(loginTimer)
      loginTimer = setTimeout(checkLogin, 1200)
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
      else notifySetup('Nothing available. Check the connected account, playback device, playlists or reward settings.')
    } catch (error) { notifySetup(error.message, true) }
  }
}

preferences.onsubmit = async event => {
  event.preventDefault()
  const values = musicValues()
  for (const field of preferences.querySelectorAll('input')) {
    values[field.name] = field.type === 'checkbox' ? field.checked : field.type === 'number' ? field.valueAsNumber : field.value.trim()
  }
  try {
    showSettings(await setupRequest('/preferences', values))
    notifySetup('Preferences saved.')
  } catch (error) { notifySetup(error.message, true) }
}


/** A desktop sign-in finishes in another browser, without exposing dashboard credentials there. */
async function checkLogin() {
  try {
    const data = await setupRequest()
    if (data.loginResult === 'waiting') {
      loginTimer = setTimeout(checkLogin, 1200)
      return
    }
    showSettings(data)
    notifySetup(results[data.loginResult] || results.failed, data.loginResult !== 'connected')
    await load()
  } catch (error) { notifySetup(error.message, true) }
}


document.querySelector('#firstRewards input').onchange = event => { services.hidden = !event.target.checked }

document.querySelector('#appleForm').onsubmit = async event => {
  event.preventDefault()
  const form = event.currentTarget
  const { team, kid, key } = form.elements
  try {
    if (key.files[0].size > 2048) throw new Error('Select your MusicKit .p8 key file.')
    const result = await setupRequest('/apple', { team: team.value.trim(), kid: kid.value.trim(), pem: await key.files[0].text() })
    form.reset()
    const link = document.querySelector('#appleLink')
    link.hidden = !result.url
    if (result.url) link.href = result.url
    notice.textContent = result.url ? 'Continue using the Apple Music sign-in link below.' : 'Finish Apple Music sign-in in your browser.'
    clearTimeout(appleTimer)
    appleTimer = setTimeout(checkApple, 1500)
  } catch (error) { notifySetup(error.message, true) }
}

async function checkApple() {
  try {
    const data = await setupRequest()
    if (data.appleResult === 'waiting') {
      appleTimer = setTimeout(checkApple, 1500)
      return
    }
    const link = document.querySelector('#appleLink')
    link.hidden = true
    link.removeAttribute('href')
    showSettings(data)
    const success = data.appleResult === 'connected'
    notifySetup(success ? 'Apple Music connected. Select a playlist below.' : 'Apple Music sign-in failed or expired.', !success)
  } catch (error) { notifySetup(error.message, true) }
}
