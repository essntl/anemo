// The Home widget: polls Entur every 45 seconds while it can be seen, shows the next
// departures, and keeps the Island's compact state up to date ("31 → Tøyen 3 min").
;(async function () {
  var STOP_KEY = 'stop'
  var DEFAULT_STOP = 'NSR:StopPlace:58366' // Jernbanetorget, Oslo
  var POLL_MS = 45000
  var timer = null
  var alerted = null

  var ready = await anemo.ready
  var rows = function () {
    var h = (ready.context.widget && ready.context.widget.h) || 2
    return h * 3
  }

  function show(result) {
    document.getElementById('stop').textContent = result.stop
    document.getElementById('updated').textContent = new Date().toLocaleTimeString(ready.locale, { hour: '2-digit', minute: '2-digit' })
    var list = document.getElementById('list')
    list.textContent = ''
    result.departures.slice(0, rows()).forEach(function (d) {
      var li = document.createElement('li')
      var line = document.createElement('span')
      line.className = 'line'
      line.textContent = d.line
      var to = document.createElement('span')
      to.className = 'to'
      to.textContent = d.to // text from Entur: set as text, never as HTML
      var when = document.createElement('span')
      when.className = 'num muted'
      when.textContent = d.inMinutes === 0 ? 'now' : d.inMinutes + ' min'
      li.append(line, to, when)
      list.append(li)
    })
  }

  async function refresh() {
    var problem = document.getElementById('problem')
    try {
      var stop = (await anemo.storage.get(STOP_KEY)) || DEFAULT_STOP
      var result = await Entur.departures(stop, 10)
      problem.hidden = true
      show(result)
      var next = result.departures[0]
      if (next) {
        await anemo.island.set({ icon: 'bus', text: next.line + ' → ' + next.to + ' ' + next.inMinutes + ' min', badge: String(next.inMinutes), tone: next.inMinutes <= 3 ? 'warning' : 'info', ttl: 300 })
        // A brief alert when the next one leaves soon (Anemo allows one a minute).
        if (next.inMinutes <= 3 && alerted !== next.at) {
          alerted = next.at
          anemo.island.alert({ text: 'Bus ' + next.line + ' in ' + next.inMinutes + ' min', icon: 'bus', tone: 'warning' }).catch(function () {})
        }
      }
    } catch (err) {
      problem.hidden = false
      problem.textContent = err.code === 'invalid_params' ? 'Set the client name in the plugin’s settings.' : 'Couldn’t reach Entur.'
    }
  }

  function poll() {
    clearTimeout(timer)
    refresh().finally(function () {
      timer = setTimeout(poll, POLL_MS)
    })
  }

  // Stop polling while the widget can't be seen; start again when it can.
  anemo.on('widget.visible', function (e) {
    clearTimeout(timer)
    if (e.visible) poll()
  })
  anemo.on('context.changed', function (ctx) {
    ready.context = ctx
  })
  anemo.on('storage.changed', function (e) {
    if (e.key === STOP_KEY) poll()
  })
  poll()
})()
