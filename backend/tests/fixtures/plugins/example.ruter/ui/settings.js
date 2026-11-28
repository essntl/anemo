// The plugin's own settings: which stop the widget and the Island show.
;(async function () {
  await anemo.ready
  var input = document.getElementById('stop')
  input.value = (await anemo.storage.get('stop')) || 'NSR:StopPlace:58366'
  document.getElementById('form').addEventListener('submit', async function (e) {
    e.preventDefault()
    await anemo.storage.set('stop', input.value.trim())
    anemo.ui.toast('Saved', 'success')
  })
})()
