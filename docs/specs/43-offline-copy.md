# Spec 43 · An instant app, with an opt-in offline copy (round 5, §5.9)

Part of spec 33 (phase 5), approved with it on 30 Nov 2026.

## The default stays

Out of the box nothing changes. Only the app's own files are cached, never your data; pages
always come from the network; with no server the small offline page shows.

## "Keep a copy on this device" (Settings → General → Offline copy)

It is set per device (`localStorage` `anemo.offline.copy`) and is off by default. When it is
on (`lib/offlineCopy.ts`):

- **The data.** The query cache is saved to IndexedDB (`anemo-offline`) two seconds after it
  changes. Only successful queries are saved. At start the saved copy is loaded before the
  first paint, so pages open at once with the last data and can be read without a
  connection. A copy older than 7 days is not used, and neither is one made by another
  build of the app (the key is the module's hashed file name), since its data shapes may
  differ.
- **Captures made offline** (Capture → a task) wait in a queue on the device
  (`queueCapture`). They are sent when the connection is back (`useOfflineSync`: at start
  and on each `online` event), with these rules:
  - They go in the order they were made.
  - One the server refuses for good (a 4xx) is dropped, not retried forever.
  - A failure for lack of a connection stops the flush and keeps the rest.
  - Captures only create, so they can't overwrite a change made elsewhere.
  
  A toast says how many went.
- **The service worker** (`public/sw.js`, version v4) is told by a message whether the copy
  is on. It keeps the newest app page whenever one loads from the network, and only when
  the server can't be reached does it show that page instead of the offline page. It always
  asks the network first, so after a deploy the new version is what loads. The kept page
  uses content-hashed assets, which are cached under their own names, so an old page never
  mixes with new code.
- **Switching it off**, "Delete the copy now" or signing out deletes the copy and the queue
  (`indexedDB.deleteDatabase`) and tells the worker to drop its kept page.

## Offline state

While the browser is offline, a line at the top says so ("Offline"). With the copy on, it
also says from when the shown data is ("Offline: showing what this device kept at 14:03").

## Not in this part

- Events and daily-note captures offline. Only tasks are queued; the others show the
  connection error.
- Editing other things offline. Pages are read-only without a connection.

## Tests

- `offlineCopy.test.ts` (with `fake-indexeddb`):
  - off by default, nothing kept;
  - kept and brought back;
  - too old is not used;
  - switching off deletes the copy and the queue;
  - the flush order and its rules.
- `e2e/tests/offline-copy.spec.ts`: off by default; on, a capture made offline is kept and
  sent when back online.
