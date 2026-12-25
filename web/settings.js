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
const songSettings = setup.querySelector('#songSettings')
const edited = new Set()
const notice = document.querySelector('#setupNotice')
let currentSettings
let onboarding = false
let loginTimer
let appleTimer

const tabList = setup.querySelector('#settingsTabs')
const menu = setup.querySelector('#settingsMenu')
const tabs = new Map()
let activeTab = 'channel'

/** Use the same panel names and groups for keyboard tabs and the compact mobile menu. */
for (const panel of setup.querySelectorAll('[data-group]')) {
  const id = panel.id.replace(/Panel$/, '')
  const label = panel.querySelector('h2').textContent
  const group = panel.dataset.group
  if (menu.lastElementChild?.label !== group) {
    const heading = document.createElement('div')
    heading.textContent = group
    heading.setAttribute('aria-hidden', 'true')
    tabList.append(heading)
    const options = document.createElement('optgroup')
    options.label = group
    menu.append(options)
  }
  const option = new Option(label, id)
  menu.lastElementChild.append(option)
  const button = document.createElement('button')
  button.id = id + 'Tab'
  button.textContent = label
  button.setAttribute('role', 'tab')
  button.setAttribute('aria-controls', panel.id)
  panel.setAttribute('role', 'tabpanel')
  panel.setAttribute('aria-labelledby', button.id)
  panel.tabIndex = 0
  button.onclick = () => selectSettingsTab(id)
  tabList.append(button)
  tabs.set(id, { button, panel, option })
  const guide = document.createElement('button')
  guide.type = 'button'
  guide.className = 'guideButton'
  guide.textContent = 'Setup guide'
  guide.setAttribute('aria-haspopup', 'dialog')
  guide.onclick = () => openGuide(guide, id === 'songs' ? 'songSetup' : id, setupHint(id))
  panel.querySelector('.panelTitle').append(guide)
}

function selectSettingsTab(id) {
  if (!tabs.has(id) || tabs.get(id).button.hidden) id = 'channel'
  const changed = id !== activeTab
  activeTab = id
  menu.value = id
  for (const [name, { button, panel }] of tabs) {
    button.setAttribute('aria-selected', name === id)
    button.tabIndex = name === id ? 0 : -1
    panel.hidden = name !== id
  }
  notice.textContent = ''
  if (!setup.hidden && !onboarding) {
    history.replaceState(null, '', '/#settings/' + id)
    const panel = tabs.get(id).panel
    if (changed && panel.getBoundingClientRect().top < 0) panel.scrollIntoView()
  }
}

menu.onchange = () => selectSettingsTab(menu.value)
tabList.onkeydown = event => {
  const visible = [...tabs.keys()].filter(id => !tabs.get(id).button.hidden)
  const index = visible.indexOf(activeTab)
  const keys = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: visible.length - 1 }
  if (!Object.hasOwn(keys, event.key)) return
  event.preventDefault()
  selectSettingsTab(visible[(keys[event.key] + visible.length) % visible.length])
  tabs.get(activeTab).button.focus()
}

/** Link prerequisites directly to their settings, including on narrow screens. */
function settingsLink(id, label) {
  const button = document.createElement('button')
  button.className = 'settingsLink'
  button.type = 'button'
  button.textContent = label
  button.onclick = () => {
    selectSettingsTab(id)
    tabs.get(activeTab).panel.focus()
  }
  return button
}

/** Point to the next missing step using saved settings, without starting a connection. */
function setupHint(id) {
  const { broadcaster, twitchConfigured, preferences, needsRewards, preview, integrations,
    spotify, appleRenewal, youtube } = currentSettings
  function hint(text, target) {
    const note = document.createElement('p')
    note.className = 'guideHint'
    note.textContent = text
    if (target && target !== id && !onboarding) {
      const link = settingsLink(target, 'Open ' + tabs.get(target).button.textContent)
      link.addEventListener('click', () => helpDialog.close(), { capture: true })
      note.append(' ', link)
    }
    return note
  }
  if (id === 'channel') {
    if (!twitchConfigured) return hint('Start with app registration. You only need to do this once per installation.')
    if (!broadcaster) return hint('Your app is registered. Skip to the sign-in steps below.')
    if (needsRewards) return hint('Sign in again as the broadcaster to grant reward access.')
    return hint('Your channel is linked. You can skip registration.')
  }
  if (id === 'chat' || id === 'defaults' || id === 'updates') return
  if (!broadcaster) return hint('Connect the account that owns the channel first.', 'channel')
  if (id === 'bot') return
  if (!preferences.rewards) return hint('Enable Channel Points and save to use rewards.', 'points')
  if (needsRewards) return hint('Sign in again as the broadcaster to grant reward access.', 'channel')
  if (id === 'points' && preview) return hint('Preview mode keeps reward creation off. Create rewards in live mode.')
  if (id === 'obs' && !integrations.obs) return hint('Connect to OBS first. Its reward controls appear after the connection test succeeds.')
  if (id === 'songs') {
    if (!Object.values(modes).some(mode => preferences[mode.name] !== 'off')) {
      return hint('Start by choosing a service. Manual review is the simplest way to try requests.')
    }
    for (const [service, ready] of [['spotify', spotify && preferences.device], ['apple', appleRenewal && preferences.playlist],
      ['youtube', youtube && preferences.youtubeList]]) {
      if (preferences[service + 'Mode'] === 'auto' && !ready) {
        return hint('Finish automatic setup for ' + serviceNames[service] + '.', service)
      }
    }
    if (!preferences.songReward) return hint('Choose a song reward and save to finish setup.')
  }
  if (['spotify', 'apple', 'youtube'].includes(id) && !preferences.songReward) {
    return hint('After saving your destination, finish by choosing a Twitch reward.', 'songs')
  }
}

const welcomeGuide = setup.querySelector('#welcomeGuide')
welcomeGuide.onclick = () => openGuide(welcomeGuide, 'channel', setupHint('channel'))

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
  select.oninput = showMusic
  modes[id] = select
  label.append(select)
  document.querySelector('#serviceModes').append(label)
}

function showMusic() {
  const selected = defaultService.value || currentSettings.preferences.defaultService
  defaultService.replaceChildren()
  for (const [id, select] of Object.entries(modes)) {
    if (select.value !== 'off') defaultService.add(new Option(serviceNames[id], id))
  }
  if ([...defaultService.options].some(option => option.value === selected)) defaultService.value = selected
  defaultService.parentElement.hidden = defaultService.length < 2
  document.querySelector('#musicGuide').textContent = defaultService.length
    ? 'Track links choose their service. Amazon Music supports manual review only.'
    : ''
}

/** Only automatic services need credentials and a playback destination. */
function showServiceTabs(data) {
  const links = setup.querySelector('#musicLinks')
  links.replaceChildren()
  for (const id of ['spotify', 'apple', 'youtube']) {
    const { button, option } = tabs.get(id)
    const automatic = data.preferences[id + 'Mode'] === 'auto'
    button.hidden = option.hidden = option.disabled = !automatic
    if (automatic) links.append(settingsLink(id, 'Set up ' + serviceNames[id]))
  }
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
  document.querySelector('#channelPanel').classList.toggle('registered', registered)
}

document.querySelector('#skipSetup').onclick = () => {
  onboarding = false
  showWelcome(currentSettings)
  selectPage(document.querySelector('[data-page=commands]'))
}
const results = {
  connected: 'Account connected.',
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
function showSettings(data, tab = activeTab) {
  currentSettings = data
  showWelcome(data)
  showIntegrations(data)
  const { broadcaster, bot, chat, spotify, preview } = data
  const mode = preview
    ? 'Preview mode · Sign-ins are saved here. Chat and rewards stay offline.'
    : 'Live mode · Connecting a channel or saving settings can start chat and rewards.'
  setup.querySelector('#mode').textContent = onboarding ? mode : ''
  if (!setup.hidden && !onboarding) document.querySelector('#summary').textContent = mode
  const botHelp = setup.querySelector('#botHelp')
  if (broadcaster) botHelp.textContent = chat ? 'Currently replying as @' + chat : 'No chat sender selected.'
  else botHelp.replaceChildren('Connect your ', settingsLink('channel', 'Twitch channel'), ' first.')
  setup.querySelector('#senderSettings').hidden = !bot && !data.preferences.separateBot
  document.querySelector('#identity').textContent = broadcaster ? '@' + broadcaster
    : data.twitchConfigured ? 'Sign in to connect your channel.' : 'Save your Twitch app below to enable sign-in.'
  document.querySelector('#sender').textContent = chat ? 'Replies as @' + chat : ''
  document.querySelector('#musicAccount').textContent = data.spotifyRenewal
    ? 'Connected · Renew by ' + new Date(data.spotifyRenewal).toLocaleDateString()
    : spotify ? 'Spotify connected' : data.spotifyConfigured ? 'Sign in to select a device.' : 'Save your Spotify app below to enable sign-in.'
  const warning = setup.querySelector('#setupWarning')
  warning.textContent = data.message
  if (data.needsRewards && !onboarding) warning.append(' Sign in under ', settingsLink('channel', 'Twitch channel'), ' to grant Channel Points access.')
  document.querySelector('#appleAccount').textContent = data.appleRenewal
    ? 'Renew by ' + new Date(data.appleRenewal).toLocaleDateString() : 'Connect to add songs to a library playlist.'
  document.querySelector('#youtubeAccount').textContent = data.youtube ? 'Google connected' : data.youtubeConfigured ? 'Sign in to select a playlist.' : 'Save your YouTube app below to enable sign-in.'
  for (const provider of ['twitch', 'spotify', 'youtube']) {
    const panel = document.querySelector('#' + provider + 'App')
    const configured = data[provider + 'Configured']
    if (!configured || panel.dataset.registered !== String(configured)) panel.open = !configured
    panel.dataset.registered = configured
    panel.querySelector('summary').textContent = configured ? 'App registered · View redirect address' : 'Register your app'
    panel.querySelector('form').hidden = Boolean(provider === 'twitch' ? broadcaster || bot : data[provider])
    panel.querySelector('code').textContent = data.callbacks[provider]
  }
  for (const button of setup.querySelectorAll('[data-role]')) {
    const role = button.dataset.role
    const provider = ['spotify', 'youtube'].includes(role) ? role : 'twitch'
    button.disabled = !data[provider + 'Configured'] || (role === 'bot' && !broadcaster)
    if (role === 'youtube') button.textContent = data.youtube ? 'Switch Google account' : 'Sign in with Google'
    if (role === 'bot') button.textContent = bot ? 'Switch bot · @' + bot : 'Connect separate bot'
    if (role === 'broadcaster') button.textContent = broadcaster ? 'Switch or renew channel' : 'Sign in with Twitch'
    if (role === 'spotify') button.textContent = spotify ? 'Switch Spotify account' : 'Sign in with Spotify'
  }
  for (const form of setup.querySelectorAll('.preferences')) {
    if (edited.has(form)) continue
    for (const field of form.querySelectorAll('input[name]')) {
      const value = data.preferences[field.name]
      if (field.type === 'checkbox') field.checked = value
      else field.value = value
    }
  }
  if (!edited.has(songSettings)) {
    for (const [id, select] of Object.entries(modes)) select.value = data.preferences[id + 'Mode']
    defaultService.replaceChildren()
    showMusic()
  }
  showServiceTabs(data)
  showUpdates(data.updates)
  selectSettingsTab(onboarding ? 'channel' : tab)
  document.querySelector('#choosePlaylists').disabled = !data.appleRenewal
  document.querySelector('#chooseYoutube').disabled = !data.youtube
  document.querySelector('#chooseDevices').disabled = !spotify
  document.querySelector('#chooseRewards').disabled = !broadcaster || !data.preferences.rewards || data.needsRewards
}

/** Open settings after the provider redirects back, then clear the one-time result. */
async function openSettings() {
  const route = location.hash.split('/')[1]
  const result = Object.hasOwn(results, route) ? results[route] : ''
  const tab = result ? sessionStorage.getItem('loginTab') : route
  if (result) sessionStorage.removeItem('loginTab')
  try {
    showSettings(await setupRequest(), tab || activeTab)
    if (result) notifySetup(result, route !== 'connected')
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
    if (!currentSettings.desktop && edited.size &&
        !confirm('Signing in will leave this page and discard unsaved preferences. Continue?')) return
    if (!onboarding && !currentSettings.desktop && origin !== location.origin) {
      if (confirm('Open ' + origin + ' for this provider? Sign in to the dashboard again if prompted, then click the sign-in button there.')) {
        location.assign(origin + '/#settings/' + activeTab)
      }
      return
    }
    try {
      if (onboarding) {
        const rewards = document.querySelector('#firstRewards input').checked
        showSettings(await setupRequest('/preferences', { ...musicValues(), rewards }))
      }
      if (!currentSettings.desktop && origin !== location.origin) {
        location.assign(origin + '/#settings/' + activeTab)
        return
      }
      const { url, waiting } = await setupRequest('/login', { role })
      if (!waiting) {
        sessionStorage.setItem('loginTab', activeTab)
        return location.assign(url)
      }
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
      const field = button.form.elements.namedItem(button.dataset.field)
      const picker = document.querySelector('#' + button.dataset.kind + 'Picker')
      picker.replaceChildren(new Option('Choose an option', ''), ...entries.map(item => new Option(item.label, item.value)))
      picker.hidden = !entries.length
      picker.onchange = () => {
        if (picker.value) {
          field.value = picker.value
          field.dispatchEvent(new Event('input', { bubbles: true }))
        }
      }
      if (entries.length) picker.focus()
      else notifySetup({
        rewards: 'No eligible rewards. Under Channel Points, create a song request reward in live mode with viewer input and queueing enabled.',
        devices: 'No devices found. Start playback on your Spotify Premium device, then choose Find devices again.',
        playlists: 'No playlists found. Create an editable Apple Music library playlist, then search again.',
        youtubeLists: 'No playlists found. Create a playlist on the connected YouTube account, then search again.'
      }[button.dataset.kind], true)
    } catch (error) { notifySetup(error.message, true) }
  }
}

/** Save only this section. Refreshes must leave drafts in the other tabs intact. */
for (const form of setup.querySelectorAll('.preferences')) {
  const panel = form.closest('[role=tabpanel]')
  const label = panel.querySelector('h2').textContent
  const { button, option } = tabs.get(panel.id.replace(/Panel$/, ''))

  function values() {
    const result = form === songSettings ? musicValues() : {}
    for (const field of form.querySelectorAll('input[name]')) {
      result[field.name] = field.type === 'checkbox' ? field.checked : field.type === 'number' ? field.valueAsNumber : field.value.trim()
    }
    return result
  }

  function markEdited(changed) {
    if (changed) edited.add(form)
    else edited.delete(form)
    button.toggleAttribute('data-edited', changed)
    option.textContent = changed ? label + ' (unsaved)' : label
    button.setAttribute('aria-label', option.textContent)
  }

  form.oninput = () => {
    notice.textContent = ''
    markEdited(Object.entries(values()).some(([key, value]) => currentSettings.preferences[key] !== value))
  }
  form.onsubmit = async event => {
    event.preventDefault()
    const submitted = values()
    try {
      const data = await setupRequest('/preferences', submitted)
      const latest = values()
      markEdited(Object.keys(submitted).some(key => submitted[key] !== latest[key]))
      showSettings(data)
      notifySetup(label + ' saved.')
    } catch (error) { notifySetup(error.message, true) }
  }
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
