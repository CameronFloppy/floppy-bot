const actions = document.querySelector('#actionForm')
const fields = actions.elements
const obsForm = document.querySelector('#obsForm')
const actionMessage = document.querySelector('#actionMessage')
const findActions = document.querySelector('#findActions')
const findTargets = document.querySelector('#findTargets')
const actionLabels = { show: 'Show', scene: 'Switch to', media: 'Restart', webhook: 'Webhook' }

function showIntegrations(data) {
  const { obs, mappings } = data.integrations
  const enabled = data.broadcaster && data.preferences.rewards && !data.needsRewards
  findActions.disabled = !enabled
  document.querySelector('#newReward').hidden = !enabled || data.preview
  document.querySelector('#confirmChannel').textContent = 'Create an enabled reward immediately on @' + data.broadcaster
  document.querySelector('#rewardForm').elements.confirm.checked = false
  document.querySelector('#queueInfo').textContent = enabled
    ? 'Only rewards created by this Twitch app can be auto-fulfilled.'
    : 'Enable rewards, save preferences and sign in with Twitch to choose a reward.'
  document.querySelector('#obsSetup summary').textContent = obs ? 'OBS saved · ' + obs : 'Connect OBS Studio'
  if (obs) obsForm.elements.address.value = obs
  document.querySelector('#mappings').replaceChildren(...mappings.map(({ title, action, reward }) => {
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
  }))
}

async function updateAction(button, run) {
  button.disabled = true
  actionMessage.textContent = ''
  try {
    actionMessage.textContent = await run()
    actionMessage.className = 'success'
  } catch (error) {
    actionMessage.textContent = error.message
    actionMessage.className = 'canceled'
  } finally { button.disabled = false }
}

findActions.onclick = () => updateAction(findActions, async () => {
  const rewards = await setupRequest('/choices', { kind: 'actions' })
  fields.reward.replaceChildren(new Option('Choose a reward', ''), ...rewards.map(item =>
    new Option(item.label + ' · ' + item.queue, item.value)))
  fields.reward.focus()
  return rewards.length ? '' : 'No custom rewards available. Song rewards are excluded.'
})

obsForm.onsubmit = event => {
  event.preventDefault()
  updateAction(event.submitter, async () => {
    const data = await setupRequest('/obs', Object.fromEntries(new FormData(obsForm)))
    obsForm.elements.password.value = ''
    showSettings(data)
    return 'Connected to OBS. Load your scenes or media to choose a target.'
  })
}

fields.kind.onchange = () => {
  const kind = fields.kind.value
  const webhook = kind === 'webhook'
  document.querySelector('#webhookFields').hidden = !webhook
  document.querySelector('#obsFields').hidden = webhook
  fields.url.required = webhook
  for (const [field, visible] of [[fields.scene, !webhook && kind !== 'media'],
    [fields.source, !webhook && kind !== 'scene'], [fields.seconds, kind === 'show']]) {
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

actions.onsubmit = event => {
  event.preventDefault()
  const reward = fields.reward.value
  if (currentSettings.integrations.mappings.some(item => item.reward === reward) && !confirm('Replace this reward’s action?')) return
  updateAction(event.submitter, async () => {
    const input = { kind: fields.kind.value, reward, scene: fields.scene.value, source: fields.source.value,
      seconds: fields.seconds.valueAsNumber || 5, url: fields.url.value.trim() }
    const data = await setupRequest('/action', input)
    actions.reset()
    fields.kind.onchange()
    showSettings(data)
    return 'Action saved. It will run on new redemptions in live mode.'
  })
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
    return music ? 'Created. Use Find eligible rewards above to select it and save preferences.'
      : 'Created. Use Find custom rewards to assign an action, or leave it manual.'
  })
}
