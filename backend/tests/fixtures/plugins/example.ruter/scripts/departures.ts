// The agent tool next_departures: the next departures from a stop, as JSON.
// input.input is what the agent passed ({stop, limit}), checked against the tool's schema.
const ENDPOINT = "https://api.entur.io/journey-planner/v3/graphql";
const GEOCODER = "https://api.entur.io/geocoder/v1/autocomplete";
const QUERY =
  "query($id: String!, $n: Int!) { stopPlace(id: $id) { name estimatedCalls(numberOfDepartures: $n) {" +
  " expectedDepartureTime destinationDisplay { frontText } serviceJourney { line { publicCode transportMode } } } } }";
const CLIENT = { "ET-Client-Name": "{{secret:ENTUR_CLIENT}}" }; // filled in by Anemo

export default async function main(input: any, anemo: any) {
  const stop = String(input.input?.stop ?? "").trim();
  const limit = Math.min(10, Math.max(1, Number(input.input?.limit ?? 5)));
  let id = stop;
  if (!stop.startsWith("NSR:")) {
    // A name: Entur's geocoder finds the stop place.
    const found = await anemo.api("http.fetch", {
      url: `${GEOCODER}?text=${encodeURIComponent(stop)}&layers=venue&size=1`,
      headers: CLIENT,
    });
    const feature = JSON.parse(found.body).features?.[0];
    if (!feature) return { stop, departures: [], note: "No such stop." };
    id = feature.properties.id;
  }
  const answer = await anemo.api("http.fetch", {
    url: ENDPOINT,
    method: "POST",
    headers: { ...CLIENT, "Content-Type": "application/json" },
    body: JSON.stringify({ query: QUERY, variables: { id, n: limit } }),
  });
  if (answer.status !== 200) return { stop, departures: [], note: `Entur answered ${answer.status}.` };
  const place = JSON.parse(answer.body).data?.stopPlace;
  if (!place) return { stop, departures: [], note: "No such stop." };
  return {
    stop: place.name,
    departures: place.estimatedCalls.map((c: any) => ({
      line: c.serviceJourney.line.publicCode,
      mode: c.serviceJourney.line.transportMode,
      to: c.destinationDisplay.frontText,
      at: c.expectedDepartureTime,
    })),
  };
}
