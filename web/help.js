/** Shared by the server welcome screen and the dashboard. Only marked public text is copyable. */
function addCopyButtons(root) {
  for (const code of root.querySelectorAll('code[data-copy]')) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = 'Copy'
    button.setAttribute('aria-label', 'Copy ' + code.dataset.copy)
    const line = document.createElement('div')
    line.className = 'copyLine'
    const result = document.createElement('small')
    result.setAttribute('role', 'status')
    code.replaceWith(line, result)
    line.append(code, button)
    button.onclick = async () => {
      try {
        await navigator.clipboard.writeText(code.textContent)
        result.textContent = 'Copied.'
      } catch {
        const range = document.createRange()
        range.selectNodeContents(code)
        const selection = window.getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
        result.textContent = 'Use Copy on the selected text, or press Ctrl+C or Command+C.'
      }
    }
  }
}
addCopyButtons(document)

/** Clone instructions only. Opening a guide never moves or submits a live form. */
const helpDialog = document.querySelector('#helpDialog')
helpDialog.querySelector('button').onclick = () => helpDialog.close()

function openGuide(trigger, topic, hint) {
  const template = document.getElementById('guide-' + topic)
  const body = helpDialog.querySelector('.guideBody')
  const title = helpDialog.querySelector('h2')
  title.textContent = template.dataset.title
  body.replaceChildren(template.content.cloneNode(true))
  if (hint) body.prepend(hint)
  for (const code of body.querySelectorAll('[data-redirect]')) {
    code.textContent = document.getElementById(code.dataset.redirect + 'App').querySelector('code').textContent
  }
  addCopyButtons(body)
  helpDialog.onclose = () => {
    if (trigger.isConnected && trigger.getClientRects().length) trigger.focus({ preventScroll: true })
  }
  helpDialog.showModal()
  title.focus({ preventScroll: true })
  body.scrollTop = 0
}
