/** Keep update requests independent of provider settings and dashboard polling. */
const updatePanel = document.querySelector('#updatesPanel')
const updateBanner = document.querySelector('#updateBanner')
const updateTab = tabs.get('updates')
let updateState
let updatePending = false

function showUpdates(data) {
  const { button, option } = updateTab
  button.hidden = option.hidden = option.disabled = !data
  button.previousElementSibling.hidden = option.parentElement.hidden = !data
  if (!data || updatePending) return
  updateState = data
  const { version, automatic, channel, checked, busy, available, ready, latest, signed, notes, error, rollback } = data
  updateBanner.hidden = !available && !rollback
  updateBanner.textContent = rollback ? 'Update rolled back · Review updates' :
    ready ? latest + ' ready to install' : latest + ' available · Review update'
  updatePanel.querySelector('#installedVersion').textContent = 'Installed v' + version
  updatePanel.querySelector('#updateStatus').textContent = busy ||
    (ready ? latest + ' verified. Restart when you’re ready.' :
      available ? latest + (signed ? ' is available.' : ' requires a manual installation. No update signature was published.') :
        !checked ? 'Check GitHub for newer versions.' : latest ? 'You’re up to date. Latest release ' + latest + '.' : 'No releases for this platform yet.')
  updatePanel.querySelector('#updateTime').textContent = checked ? 'Last checked ' + new Date(checked).toLocaleString() : ''
  updatePanel.querySelector('#updateError').textContent = error || (rollback ? 'Startup check failed. Your previous version was restored.' : '')
  updatePanel.querySelector('#releaseDetails').hidden = !available
  updatePanel.querySelector('#releaseNotes').textContent = notes || 'No release notes provided.'
  updatePanel.querySelector('#autoUpdates').checked = automatic
  updatePanel.querySelector('#updateChannel').value = channel
  updatePanel.querySelector('#downloadUpdate').hidden = !available || !signed || ready
  updatePanel.querySelector('#installUpdate').hidden = updatePanel.querySelector('#discardUpdate').hidden = !ready
  updatePanel.querySelector('#checkUpdates').hidden = ready
  for (const control of updatePanel.querySelectorAll('button:not(.guideButton), input, select')) control.disabled = Boolean(busy)
}

async function updateAction(action, values = {}) {
  if (updatePending) return
  const progress = { download: 'Downloading and verifying…', check: 'Checking GitHub…', install: 'Preparing to restart…' }
  const previous = updateState
  showUpdates({ ...previous, ...values, busy: progress[action] || 'Saving…' })
  updatePending = true
  let data
  try {
    data = await setupRequest('/updates', { action, ...values })
  } catch (error) {
    data = { ...previous, busy: '', error: error.message }
  } finally {
    updatePending = false
    showUpdates(data)
  }
}

function updatePreferences() {
  return updateAction('preferences', {
    automatic: updatePanel.querySelector('#autoUpdates').checked,
    channel: updatePanel.querySelector('#updateChannel').value
  })
}

updateBanner.onclick = () => {
  history.replaceState(null, '', '/#settings/updates')
  selectPage(document.querySelector('[data-page=settings]'))
}
updatePanel.querySelector('#autoUpdates').onchange = updatePreferences
updatePanel.querySelector('#updateChannel').onchange = updatePreferences
updatePanel.querySelector('#checkUpdates').onclick = () => updateAction('check')
updatePanel.querySelector('#downloadUpdate').onclick = () => updateAction('download', { tag: updateState.latest })
updatePanel.querySelector('#discardUpdate').onclick = () => updateAction('discard')
updatePanel.querySelector('#installUpdate').onclick = () => {
  const tag = updateState.latest
  if (confirm('Install ' + tag + ' and restart now? Chat and rewards will disconnect briefly. Unsaved edits will be lost.')) {
    updateAction('install', { tag, confirm: true })
  }
}
showUpdates()
