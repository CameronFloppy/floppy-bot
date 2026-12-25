const form = document.querySelector('form')
const message = form.querySelector('[role=alert]')
const button = form.querySelector('.primary')
const codeHelp = document.querySelector('#codeHelp')
codeHelp.onclick = () => openGuide(codeHelp, 'server')

form.onsubmit = async event => {
  event.preventDefault()
  const { password, confirm, code } = form.elements
  if (password.value !== confirm.value) {
    message.textContent = 'Passwords do not match. Retype the confirmation.'
    confirm.focus()
    return
  }
  button.disabled = true
  try {
    const response = await fetch('/initialize', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: password.value, code: code.value })
    })
    if (!response.ok) throw new Error('Use the newest code. If it expired, open “How do I get a code?” and run the command again.')
    form.reset()
    location.reload()
  } catch (error) {
    message.textContent = error.message
    button.disabled = false
  }
}
