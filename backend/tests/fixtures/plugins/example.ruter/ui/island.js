// The Island's opened view: the next four departures.
;(async function () {
  await anemo.ready
  var stop = (await anemo.storage.get('stop')) || 'NSR:StopPlace:58366'
  var result = await Entur.departures(stop, 4)
  document.getElementById('stop').textContent = result.stop
  var list = document.getElementById('list')
  result.departures.forEach(function (d) {
    var li = document.createElement('li')
    li.textContent = d.line + ' ' + d.to + ' · ' + (d.inMinutes === 0 ? 'now' : d.inMinutes + ' min')
    list.append(li)
  })
})()
