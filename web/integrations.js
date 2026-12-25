const actions = document.querySelector('#actionForm')
const fields = actions.elements
const obsForm = document.querySelector('#obsForm')
const findTargets = document.querySelector('#findTargets')
const actionLabels = { show: 'Show', scene: 'Switch to', media: 'Restart', webhook: 'Webhook' }

function showIntegrations(data) {
  const { obs, mappings } = data.integrations
  const enabled = data.broadcaster && data.preferences.rewards && !data.needsRewards
  document.querySelector('#newReward').hidden = !enabled || data.preview
  document.querySelector('#confirmChannel').textContent = 'Create an enabled reward immediately on @' + data.broadcaster
  document.querySelector('#rewardForm').elements.confirm.checked = false
  const help = document.querySelector('#rewardHelp')
  if (!enabled) help.textContent = 'Reward creation requires a connected channel with reward access.'
  else help.textContent = data.preview ? 'Reward creation is available in live mode only.' : ''
  for (const hint of setup.querySelectorAll('.rewardAccess')) {
    if (!enabled) hint.replaceChildren('Requires ', settingsLink('points', 'Channel Points'), ' and Twitch reward access.')
    else hint.textContent = hint.closest('#songsPanel') ? '' : 'One action per reward. Only rewards created by this app can be auto-fulfilled.'
  }
  const connection = document.querySelector('#obsSetup')
  connection.querySelector('summary').textContent = obs ? 'OBS saved · ' + obs : 'Connect OBS Studio'
  if (!obs || connection.dataset.address !== obs) {
    connection.open = !obs
    if (obs) obsForm.elements.address.value = obs
    connection.dataset.address = obs || ''
  }
  actions.hidden = !obs
  for (const form of setup.querySelectorAll('.rewardAction')) {
    form.querySelector('.findActions').disabled = !enabled
    form.querySelector('.primary').disabled = !enabled
    const webhook = form !== actions
    const entries = mappings.filter(item => (item.action.kind === 'webhook') === webhook)
    form.parentElement.querySelector('.mappings').replaceChildren(...entries.map(mappingRow))
  }
}

function mappingRow({ title, action, reward }) {
  const row = element('div', '', 'row')
  const remove = element('button', 'Remove')
  remove.onclick = () => {
    if (confirm('Remove the action for ' + title + '?')) {
      updateAction(remove, async () => {
        showSettings(await setupRequest('/remove', { reward }))
        return 'Action removed.'
      })
    }
  }
  const detail = [actionLabels[action.kind], action.scene, action.source, action.kind === 'show' ? action.seconds + 's' : '']
  row.append(element('b', title), element('div', detail.filter(Boolean).join(' · '), 'detail'), remove)
  return row
}

async function updateAction(button, run) {
  button.disabled = true
  notice.textContent = ''
  try {
    const message = await run()
    if (message) notifySetup(message)
  } catch (error) { notifySetup(error.message, true) }
  finally { button.disabled = false }
}

/** The two action forms keep their own selection, but share Twitch's reward list. */
for (const form of setup.querySelectorAll('.rewardAction')) {
  const find = form.querySelector('.findActions')
  const picker = form.elements.reward
  find.onclick = () => updateAction(find, async () => {
    const rewards = await setupRequest('/choices', { kind: 'actions' })
    picker.replaceChildren(new Option('Choose a reward', ''), ...rewards.map(item =>
      new Option(item.label + ' · ' + item.queue, item.value)))
    picker.focus()
    return rewards.length ? '' : 'No custom rewards available. Create one under Channel Points in live mode. The selected song reward is excluded.'
  })

  form.onsubmit = event => {
    event.preventDefault()
    const reward = picker.value
    const existing = currentSettings.integrations.mappings.find(item => item.reward === reward)
    if (existing) {
      const type = existing.action.kind === 'webhook' ? 'webhook' : 'OBS action'
      if (!confirm('Replace the ' + type + ' for “' + existing.title + '”? Each reward can have only one action.')) return
    }
    updateAction(event.submitter, async () => {
      const input = form === actions
        ? { kind: fields.kind.value, reward, scene: fields.scene.value, source: fields.source.value,
            seconds: fields.seconds.valueAsNumber || 5 }
        : { kind: 'webhook', reward, url: form.elements.url.value.trim() }
      const data = await setupRequest('/action', input)
      form.reset()
      if (form === actions) fields.kind.onchange()
      showSettings(data)
      return 'Action saved. It will run on new redemptions in live mode.'
    })
  }
}

obsForm.onsubmit = event => {
  event.preventDefault()
  updateAction(event.submitter, async () => {
    const data = await setupRequest('/obs', Object.fromEntries(new FormData(obsForm)))
    obsForm.elements.password.value = ''
    fields.kind.onchange()
    showSettings(data)
    return 'Connected to OBS. Load your scenes or media to choose a target.'
  })
}

fields.kind.onchange = () => {
  const kind = fields.kind.value
  for (const [field, visible] of [[fields.scene, kind !== 'media'],
    [fields.source, kind !== 'scene'], [fields.seconds, kind === 'show']]) {
    field.parentElement.hidden = !visible
    field.required = visible
    field.disabled = !visible
  }
  fields.scene.replaceChildren()
  fields.source.replaceChildren()
  document.querySelector('#obsHelp').textContent = kind === 'show'
    ? 'Choose a hidden source. Keep OBS and Floppy Bot running until it hides again.'
    : kind === 'scene' ? 'This changes the live program scene until you switch again.' : 'Restarts an existing media input.'
}
fields.kind.onchange()

async function loadTargets(kind, field) {
  field.replaceChildren()
  const names = await setupRequest('/targets', { kind, scene: fields.scene.value })
  field.replaceChildren(new Option('Choose a target', ''), ...names.map(name => new Option(name, name)))
  return names.length ? '' : 'No matching targets found in OBS.'
}
findTargets.onclick = () => updateAction(findTargets, () => fields.kind.value === 'media'
  ? loadTargets('media', fields.source) : loadTargets('scenes', fields.scene))
fields.scene.onchange = () => {
  if (fields.kind.value === 'show') updateAction(findTargets, () => loadTargets('sources', fields.source))
}

document.querySelector('#rewardForm').onsubmit = event => {
  event.preventDefault()
  const form = event.currentTarget
  const { title, cost, song, confirm } = form.elements
  if (!confirm.checked) return
  confirm.checked = false
  updateAction(event.submitter, async () => {
    const music = song.checked
    try {
      await setupRequest('/create-reward', { title: title.value, cost: cost.valueAsNumber, song: music,
        confirmChannel: currentSettings.broadcaster })
    } catch {
      throw new Error('Could not confirm creation. Check your Twitch rewards before trying again.')
    }
    form.reset()
    document.querySelector('#newReward').open = false
    return music ? 'Created. Choose Find eligible rewards under Song requests and save.'
      : 'Created. Assign an action under Webhooks or OBS Studio, or leave the reward manual.'
  })
}
