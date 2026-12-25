const $ = selector => document.querySelector(selector)
const dialog = $('#commandDialog')
const search = $('#listing input[type=search]')
const filter = $('#listing select')
let page = 'commands'
let state = { commands: [], songs: [], rewards: [] }
let editing
let revision = 0

/** Build text nodes for all viewer and administrator supplied strings. */
function element(tag, text = '', style = '') {
  const item = document.createElement(tag)
  item.textContent = text
  item.className = style
  return item
}

/** Refresh dashboard data, ignoring old polling results after a change. */
async function load(method = 'GET', name = '', command) {
  const version = ++revision
  const response = await fetch('/api/commands' + (name ? '/' + name : ''), {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command)
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || 'Could not update dashboard')
  if (version !== revision) return
  showUpdates(data.updates)
  $('#missingDefaults').textContent = data.missingDefaults.length
    ? 'Ready to restore — ' + data.missingDefaults.join(', ')
    : 'All built-in commands are present.'
  $('#restoreDefaults').disabled = !data.missingDefaults.length
  $('#error').textContent = ''
  $('#channel').textContent = data.channel === 'Offline' ? 'No channel' : '#' + data.channel
  $('#status').textContent = data.online ? 'Connected' : 'Offline'
  $('#status').className = data.online ? 'live' : ''
  const changed = JSON.stringify(state[page]) !== JSON.stringify(data[page])
  state = data
  if (changed || method !== 'GET') render()
}

/** Report network failures without losing the current filters. */
function report(error) {
  $('#error').textContent = error.message
  $('#status').textContent = 'Check connection'
  $('#status').className = ''
}

/** Open the same form for new commands and edits. */
function edit(command) {
  editing = command
  $('#title').textContent = command ? 'Edit command' : 'New command'
  $('#name').value = command?.name ?? '!'
  $('#response').value = command?.response ?? ''
  $('#enabled').checked = command?.enabled ?? true
  $('#formError').textContent = ''
  dialog.showModal()
  $('#name').focus()
}

/** Keep the selected command fixed even if the dashboard refreshes while the dialog is open. */
const deleteDialog = $('#deleteDialog')
const confirmDelete = $('#confirmDelete')
const cancelDelete = $('#cancelDelete')
cancelDelete.onclick = () => deleteDialog.close()
deleteDialog.oncancel = event => {
  if (confirmDelete.disabled) event.preventDefault()
}

function askToDelete({ name, builtin }) {
  $('#deleteName').textContent = name
  $('#deleteWarning').textContent = builtin
    ? 'This built-in command will stop replying in chat. You can restore it in Settings → Built-in commands.'
    : 'This permanently removes the command and its reply. You can turn it off instead to keep it for later.'
  $('#deleteError').textContent = ''
  confirmDelete.onclick = async () => {
    confirmDelete.disabled = cancelDelete.disabled = true
    try {
      await load('DELETE', name)
      deleteDialog.close()
      $('#create').focus()
    } catch (error) {
      $('#deleteError').textContent = error.message
    } finally {
      confirmDelete.disabled = cancelDelete.disabled = false
    }
  }
  deleteDialog.showModal()
}

/** Render a switch and editing controls for each command. */
function commandRow(command) {
  const row = element('div', '', 'row')
  const trigger = element('div', '', 'trigger')
  trigger.append(element('code', command.name), element('small', command.builtin ? 'Built-in' : 'Custom'))
  const actions = element('div', '', 'actions')
  if (!command.builtin) {
    const change = element('button', 'Edit')
    change.onclick = () => edit(command)
    actions.append(change)
  }
  const remove = $('#deleteButton').content.firstElementChild.cloneNode(true)
  remove.title = 'Delete ' + command.name
  remove.setAttribute('aria-label', remove.title)
  remove.onclick = () => askToDelete(command)
  const toggle = element('button')
  toggle.setAttribute('role', 'switch')
  toggle.setAttribute('aria-label', 'Enable ' + command.name)
  toggle.setAttribute('aria-checked', command.enabled)
  toggle.onclick = () => load('PUT', command.name, { ...command, enabled: !command.enabled }).catch(report)
  actions.append(toggle, remove)
  row.append(trigger, element('div', command.response, 'detail'), actions)
  return row
}

/** Show matched tracks with Spotify links, without turning viewer input into HTML. */
function historyRow(item) {
  const row = element('div', '', 'row')
  const viewer = element('div', item.viewer, 'trigger')
  viewer.append(element('small', new Date(item.redeemed).toLocaleString()))
  const detail = element('div', item.song ? item.input || 'Empty request' : item.title, 'detail')
  if (item.track && !item.spotifyId) detail.prepend(element('b', item.track), element('br'))
  if (item.spotifyId) {
    const link = element('a', 'Spotify · ' + item.track)
    link.href = 'https://open.spotify.com/track/' + encodeURIComponent(item.spotifyId)
    link.target = '_blank'
    link.rel = 'noreferrer'
    detail.prepend(link, element('br'))
  }
  detail.append(element('small', item.cost.toLocaleString() + ' points'))
  if (item.reviewUrl && item.status === 'REVIEW') {
    const link = element('a', 'Open in ' + serviceNames[item.provider])
    link.href = item.reviewUrl
    link.target = '_blank'
    link.rel = 'noreferrer'
    detail.append(element('br'), link)
  }
  const labels = { UNFULFILLED: 'Pending', FULFILLED: 'Fulfilled', CANCELED: 'Refunded', PROCESSING: 'Running', ACCEPTED: 'Awaiting Twitch', REVIEW: 'Check queue' }
  row.append(viewer, detail, element('span', labels[item.status] ?? item.status, 'badge ' + item.status.toLowerCase()))
  if (item.manageable) {
    const actions = element('div', '', 'actions')
    for (const [label, status] of [['Fulfill', 'FULFILLED'], ['Refund', 'CANCELED']]) {
      const button = element('button', label)
      button.onclick = async () => {
        if (!confirm(label + ' ' + item.title + ' for ' + item.viewer + '?')) return
        button.disabled = true
        try {
          const response = await fetch('/api/redemptions/' + encodeURIComponent(item.id), {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status })
          })
          if (!response.ok) throw new Error((await response.json()).error)
          await load()
        } catch (error) {
          $('#error').textContent = error.message
          button.disabled = false
        }
      }
      actions.append(button)
    }
    row.append(actions)
  } else if (!item.song && ['UNFULFILLED', 'REVIEW'].includes(item.status) && state.online) {
    const link = element('a', 'Manage in Twitch')
    link.href = 'https://www.twitch.tv/popout/' + encodeURIComponent(state.channel) + '/reward-queue'
    link.target = '_blank'
    link.rel = 'noreferrer'
    row.append(link)
  }
  return row
}

/** Apply the current filters and display the selected tab. */
function render() {
  if (page === 'settings') return
  const commands = page === 'commands'
  const items = state[page]
  $('#summary').textContent = commands
    ? items.filter(item => item.enabled).length + ' of ' + items.length + ' enabled'
    : 'Latest 100 observed redemptions · refreshes every 10 seconds'
  const rows = items.filter(item => {
    const status = commands ? (item.enabled ? 'Enabled' : 'Disabled') : item.status
    const text = commands ? [item.name, item.response] : [item.viewer, item.title, item.input, item.track]
    return (!filter.value || status === filter.value) && text.join(' ').toLowerCase().includes(search.value.trim().toLowerCase())
  })
  $('#rows').replaceChildren(...rows.map(commands ? commandRow : historyRow))
  if (!rows.length) {
    const empty = commands ? 'Add a command or restore defaults in Settings → Built-in commands.' : 'No entries yet.'
    $('#rows').append(element('p', items.length ? 'No matching entries.' : empty, 'empty'))
  }
}

/** Reset filters when switching between commands and reward history. */
function selectPage(tab) {
  page = tab.dataset.page
  for (const button of document.querySelectorAll('nav button')) button.setAttribute('aria-pressed', tab === button)
  $('h1').textContent = tab.textContent
  $('#create').hidden = page !== 'commands'
  $('#pageHelp').hidden = page === 'settings'
  $('#settings').hidden = page !== 'settings'
  $('#listing').hidden = page === 'settings'
  if (page === 'settings') {
    $('#summary').textContent = ''
    openSettings()
    return
  }
  history.replaceState(null, '', '/')
  search.value = ''
  search.placeholder = 'Search ' + tab.textContent.toLowerCase()
  filter.replaceChildren(new Option('All statuses', ''))
  const options = page === 'commands' ? { Enabled: 'Enabled', Disabled: 'Disabled' } :
    { UNFULFILLED: 'Pending', FULFILLED: 'Fulfilled', CANCELED: 'Refunded', PROCESSING: 'Running', ACCEPTED: 'Awaiting Twitch', REVIEW: 'Check queue' }
  for (const [value, label] of Object.entries(options)) filter.add(new Option(label, value))
  render()
}

$('#commandDialog form').onsubmit = async event => {
  event.preventDefault()
  const save = $('#commandDialog form .primary')
  save.disabled = true
  try {
    await load(editing ? 'PUT' : 'POST', editing?.name, {
      name: $('#name').value, response: $('#response').value, enabled: $('#enabled').checked
    })
    search.value = filter.value = ''
    render()
    dialog.close()
  } catch (error) {
    $('#formError').textContent = error.message
  } finally {
    save.disabled = false
  }
}
$('#pageHelp').onclick = event => openGuide(event.currentTarget, page)
$('#create').onclick = () => edit()
$('#restoreDefaults').onclick = async event => {
  const button = event.currentTarget
  button.disabled = true
  try {
    await load('POST', 'restore-defaults')
    notifySetup('Deleted built-in commands restored.')
  } catch (error) {
    button.disabled = false
    notifySetup(error.message, true)
  }
}
$('#cancel').onclick = () => dialog.close()
search.oninput = filter.onchange = render
for (const tab of document.querySelectorAll('nav button')) tab.onclick = () => selectPage(tab)
async function initialize() {
  try {
    const data = await setupRequest()
    onboarding = data.firstRun && !location.hash.startsWith('#settings')
    selectPage(onboarding || location.hash.startsWith('#settings') ? $('[data-page=settings]') : $('nav button'))
  } catch (error) { report(error) }
}
initialize()
load().catch(report)
setInterval(() => load().catch(report), 10000)
