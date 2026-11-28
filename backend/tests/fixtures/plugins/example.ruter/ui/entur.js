// Entur's JourneyPlanner v3 (GraphQL), shared by the widget and the Island view.
// The request goes through Anemo's server (http.fetch): the frame itself can't reach the
// network, and the ET-Client-Name value is a secret the server fills in.
;(function () {
  var ENDPOINT = 'https://api.entur.io/journey-planner/v3/graphql'
  var QUERY =
    'query($id: String!, $n: Int!) { stopPlace(id: $id) { name estimatedCalls(numberOfDepartures: $n) {' +
    ' expectedDepartureTime destinationDisplay { frontText } serviceJourney { line { publicCode transportMode } } } } }'

  function minutesUntil(iso) {
    return Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 60000))
  }

  async function departures(stop, n) {
    var answer = await anemo.call('http.fetch', {
      url: ENDPOINT,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'ET-Client-Name': '{{secret:ENTUR_CLIENT}}' },
      body: JSON.stringify({ query: QUERY, variables: { id: stop, n: n || 5 } }),
    })
    if (answer.status !== 200) throw new Error('Entur answered ' + answer.status)
    var place = (JSON.parse(answer.body).data || {}).stopPlace
    if (!place) return { stop: stop, departures: [] }
    return {
      stop: place.name,
      departures: place.estimatedCalls.map(function (c) {
        return {
          line: c.serviceJourney.line.publicCode,
          mode: c.serviceJourney.line.transportMode,
          to: c.destinationDisplay.frontText,
          at: c.expectedDepartureTime,
          inMinutes: minutesUntil(c.expectedDepartureTime),
        }
      }),
    }
  }

  window.Entur = { departures: departures }
})()
