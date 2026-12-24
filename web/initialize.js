const form = document.querySelector('form')
const message = form.querySelector('[role=alert]')
const button = form.querySelector('button')

form.onsubmit = async event => {
  event.preventDefault()
  const { password, confirm, code } = form.elements
  if (password.value !== confirm.value) {
    message.textContent = 'Passwords do not match.'
    return
  }
  button.disabled = true
  try {
    const response = await fetch('/initialize', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: password.value, code: code.value })
    })
    if (!response.ok) throw new Error('Check the code or request a fresh one on the server.')
    form.reset()
    location.reload()
  } catch (error) {
    message.textContent = error.message
    button.disabled = false
  }
}
