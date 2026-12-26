# iot-sender

![CI](https://github.com/jimmy-morgan/iot-sender/actions/workflows/ci.yml/badge.svg)

Mock Tive sender: a small web app that generates Tive webhook payloads, sends them to the Integration API (`iot-api`), and shows the API's answer, what the worker did with each payload, the quarantine and the latest stored readings.

Deployed URL: https://iot-sender.onrender.com (sending to the API at https://iot-api-aqqt.onrender.com). The browser asks for a shared password (any user name), sent along with the API key.

| Action | Sends | Shows |
|---|---|---|
| [Send one reading](#send-one-reading) | one payload built from the form or a preset | the webhook answer, the job outcome and the stored PAXAFE JSON |
| [Send all samples](#send-all-samples) | the 13 provided sample payloads, as given | a table of expected vs actual per sample, pass or fail |
| [Simulate a trip](#simulate-a-trip) | 1–50 realistic readings for one device and shipment | a table per reading and the outcome counts |
| [Burst](#burst) | 1–200 distinct readings, 10 at a time | 202 / 429 / other counts and latency |
| [Quarantine](#quarantine) | a replay of a quarantined payload | the latest 10 quarantined payloads and the replay outcome |

The UI is a small React + TypeScript app built with Vite and styled with Tailwind. It talks only to this app's Fastify server, which acts as a thin backend-for-frontend: it builds the payloads, posts them to the API with the API key it holds, and relays the job, readings and quarantine lookups. The key never reaches the browser, and the API needs no CORS. See [Architecture](#architecture).

## Setup

Needs a running Integration API (see the `iot-api` README: `docker compose up`) and its `TIVE_API_KEY`, which this app sends as `API_KEY`.

**Use Docker.** It is the only requirement. The code targets Node 26, which most machines don't have yet, and the image brings its own:

```sh
docker build -t iot-sender .
docker run --rm -p 3001:3001 -e API_URL=http://host.docker.internal:3000 -e API_KEY=<sender key> \
  -e SENDER_PASSWORD=<choose one> -e REQUEST_TIMEOUT_MS=5000 iot-sender
```

Then open http://localhost:3001 and enter the password with any user name.

With Node 26 installed natively:

```sh
npm ci
cp .env.example .env     # set API_KEY and SENDER_PASSWORD
npm run build && npm start
```

For development with live reload, run `npm run dev` and open http://localhost:5173 (see [Development](#development)).

`npm start` and `npm run dev` read `.env` if present; variables already set in the environment win.

| Variable | Meaning |
|---|---|
| `HOST` | Listen address; `0.0.0.0` makes the app reachable from other machines and is required in a container |
| `PORT` | Listen port (for example `3001`; Render injects its own) |
| `API_URL` | Integration API base URL, `http:` or `https:`. A path prefix is kept: `https://host/ingest` posts to `https://host/ingest/api/webhook/tive` |
| `QUEUE_DASHBOARD_URL` | Optional. Adds a *Queue dashboard* link to the API's Bull Board, for example `http://localhost:3000/admin/queues/queue/tive-webhooks`. Leave unset where the board is off (it is on Render); the link would only 404 |
| `PUBLIC_API_URL` | Optional. The API's URL as the browser reaches it, for the API docs link; defaults to `API_URL`. Set it when `API_URL` only resolves from the server, such as `http://api:3000` on a compose network |
| `API_KEY` | Sent as `x-api-key`: the API's `TIVE_API_KEY`. Never shown or logged. |
| `SENDER_PASSWORD` | The shared password the browser asks for, with any user name. Required; every route except `/health` needs it. |
| `REQUEST_TIMEOUT_MS` | Per-request timeout in milliseconds (at least 1) |
| `VITE_PORT`, `VITE_HOST` | Development only. Where `npm run dev` serves the live-reload page; default `localhost:5173` |
| `DEV_PROXY_SIGN_IN` | Development only. `true` lets the dev proxy sign in with `SENDER_PASSWORD` even when `VITE_HOST` isn't loopback; use it only behind a loopback-only port |

An invalid or missing variable stops the server with exit code 1 and names the variable.

## Pipeline health

The first section shows the API's own view of the pipeline, from its `GET /api/pipeline`: whether the API is accepting and Valkey, PostgreSQL and the worker are up (the worker by a heartbeat it writes every 5 seconds), the overall status (*Operational*, *Degraded* when readings would queue up instead of being stored, *Down* when the webhook can't accept), how many payloads were received, stored, duplicates, conflicts, rejected and dead-lettered, the queue depth, the failed jobs the queue still keeps (the worker records each in the quarantine, checking every minute), Valkey's memory against its limit, the p95 webhook response time for accepted payloads (from the moment the request arrives) and the p95 time from accepted to stored for new readings, over the last 500 samples. It reloads after every send, replay and run, once more when the run's last queued job settles (or following it gives up after 10 seconds), and on **Refresh**; it doesn't poll on a timer. It says when it last got an answer. When a refresh fails it shows *Unavailable* rather than the last good answer, and counts the API can't read show as `–`, not zero. Stored, conflicts, rejected and dead letters are counted from the database, so they follow deletes; received and duplicates are events with no table, counted in Valkey since the time shown.

*p95* is the 95th percentile: 95% of the measured requests were at or under that time, and only the slowest 5% took longer. It shows how slow things are for nearly everyone, which an average (barely moved by a few slow requests) or a maximum (decided by one fluke) doesn't.

## API status

The header shows whether the webhook would accept a payload right now, from the API's `/ready` (which checks Valkey). Opening the page asks every 5 seconds until it answers, which also starts a sleeping free-tier API waking, and shows *API waking up* meanwhile; it can take about a minute. It stops asking once the API is ready, or after 2 minutes (*API not answering*). It starts asking again, at most once every 5 seconds, when a later request finds the API gone (a network error, a 503 or 504, or a send that failed or got a 503), and **Refresh** does the same after it gave up. The lists reload when it comes back only if a check had actually found it not ready. When the API comes back, the quarantine and readings lists load again. Whether readings are actually being processed and stored is shown separately, under [Pipeline health](#pipeline-health).

## Send one reading

| Field | Tive payload |
|---|---|
| Device ID (IMEI) | `DeviceId` |
| Device name | `DeviceName` and `EntityName` |
| Temperature (°C) | `Temperature.Celsius` (`Fahrenheit` is computed from it only when it is a number, otherwise `null`) |
| Humidity (%) | `Humidity.Percentage` |
| Battery (%) | `Battery.Percentage` (with `Estimation: "N/A"`, `IsCharging: false`) |
| Timestamp (ms) | `EntryTimeEpoch`, and `EntryTimeUtc` from it |
| Latitude / Longitude | `Location.Latitude` / `Location.Longitude` |

The form sends what is entered, unchecked, so wrong data reaches the API and its validation can be tried. Every submit is sent:

- Device ID and device name are sent exactly as typed, blank (`""`) included.
- A numeric field whose text parses as a finite number is sent as a JSON number. Any other non-blank text is sent as the string typed (`"abc"`, or `"91"` with its quotes). A blank numeric field is sent as `null` (`Temperature.Celsius: null`, `Humidity: null`, `Battery: null`, `Location.Latitude: null`).
- A blank Timestamp uses the time you press Send, so each submit is a new reading. `EntryTimeUtc` is derived from the Timestamp when it is a valid number, otherwise from the time of Send.
- Every other field (cellular, accelerometer, light, address, location method, accuracy, shipment) is a fixed value from the schema's example, unless a preset sets it.
- The defaults are the example in `tive-incoming-schema.json`. **Reset to defaults** puts them back and clears the preset.

### Presets

The preset buttons above the form fill it at once, without a page load; you still press **Send**. The chosen preset's name is sent with the form, and the server applies the values the form doesn't show, so they still apply after you edit the visible fields.

| Preset | Fills | Expects |
|---|---|---|
| Valid cold chain (`valid-cold-chain`) | the schema example | `stored` |
| Zero readings (`zero-readings`) | 0 °C, 0 % humidity, 0 lux | `stored`, zeros kept, not nulls |
| Fractional accuracy and battery (rounded) (`fractional-accuracy-battery`) | accuracy 0.4 m, battery 87.5 % | `stored`, accuracy 0.4 → 0, battery 87.5 → 88 (the PAXAFE schema's integers) |
| Seconds timestamp (`seconds-timestamp`) | a 10-digit epoch, `1766491200` | `rejected · 400` |
| Invalid coordinates (`invalid-coordinates`) | latitude 95 | `rejected · 400` |
| Probe temperature sentinel (`probe-sentinel`) | `ProbeTemperature` 327.67 °C / 621.806 °F | `stored`, probe temperature nulled and flagged `probe_temperature_sentinel` |
| Numbers sent as strings (`string-numbers`) | `Temperature.Celsius` `"10.5"` and `Fahrenheit` `"50.9"` as JSON strings | `rejected · 400`, quarantined |
| Conflicting duplicate (`conflicting-duplicate`) | its own IMEI `863257063359999` and timestamp `1739300000000`, 7.25 °C | `stored` the first time; sent again with another temperature: `conflict` |

**Conflicting duplicate**: send it, change the temperature and send again. The same IMEI and timestamp with a different value is a different payload, so it gets a new job ID and the worker answers `conflict`; sending the same values again is a byte-identical resend and shows the duplicate message. It uses an IMEI and timestamp no sample uses, so it never changes the outcome of **Send all samples**, whichever you run first.

### Resend last payload

After a send, **Resend last payload** posts the exact JSON that was just sent again, byte for byte. The page keeps the JSON in memory and the server sends it with the key. Resending an accepted payload shows the duplicate message below, and nothing new is stored.

### Results

Beside the form, the result panel shows a progress bar (Sent, Queued, Processing, outcome), the HTTP status, the round-trip time, the job ID, the stored reading's UUID and an outcome message, with tabs for the payload sent and both PAXAFE documents. The webhook answer:

| Outcome | When | Detail |
|---|---|---|
| `accepted` | 202 | the full `job_id` |
| `rate_limited` | 429 | the `Retry-After` value |
| `rejected` | any other HTTP response | the body's `error`, plus its `message` when present (for example `validation_failed: /Location/Latitude must be <= 90`) |
| `failed` | timeout or network error | `timeout after N ms` or the error |

Sends answer as soon as the webhook does. After a 202 the page polls `GET /api/jobs/:job_id` through the server every 300 ms for up to 10 seconds, and a progress bar shows the job live: Sent, Queued, Processing, then the outcome. Starting another send stops the previous one's polling. The job ID covers the whole payload: a byte-identical resend gets the same job ID, while the same IMEI and timestamp with different values gets a new one.

| Job outcome | Shown |
|---|---|
| `stored` | `stored · reading <uuid> · device <uuid>`, and the reading's PAXAFE sensor and location JSON |
| `duplicate` | `duplicate · this reading was already stored, nothing new stored · stored reading <uuid>` |
| `conflict` | `Conflict · a different reading for this device and timestamp is already stored; this one was quarantined · stored reading <uuid>` (amber) |
| same job ID as a completed send on this page | `Duplicate: same job as the previous send, nothing new stored` (a Resend, or the same payload sent again while the API still keeps the job). Only `stored` and `duplicate` jobs are remembered, and reloading the page forgets them |
| job `failed` | `Job failed: <reason>` |
| not finished | `Still waiting after 10 s` (or `active`) |
| lookup failed | `Result unavailable: <reason>` (for example `rate_limited, Retry-After: 30`); the webhook result is still shown |

## Send all samples

**Send all samples** posts each payload in `samples/sample-tive-payloads.json` (a verbatim copy of the exercise's `sample-tive-payloads.json`) as `JSON.stringify(payload)`, one after another. Each accepted job is followed from the moment it is accepted, alongside the remaining sends, and all polling stops at one deadline 3 s after the last send, so the whole run takes a few seconds.

Each row shows the sample, its description, what the API should do, the HTTP answer, the job outcome, a detail (reading UUID, API error message or failure reason) and **pass** or **fail**:

| Sample | Expected |
|---|---|
| Standard Temperature Shipment | `stored` |
| Device A571992 Reading | `rejected 400` (latitude 95), quarantined |
| GPS Location Shipment | `stored` |
| Vaccine Shipment Checkpoint | `stored`; probe 327.67 is a sentinel → `probe_temperature` null, flag `probe_temperature_sentinel` |
| Device Name Only | `rejected 400` (no `DeviceId`), quarantined |
| Biologics Replenishment Shipment | `rejected 400` (seconds epoch), quarantined |
| Cellular Location Only | `stored`; probe -32768 is a sentinel → `probe_temperature` null, flag `probe_temperature_sentinel` |
| Standard Temperature Shipment Update | `rejected 400` (numbers sent as strings), quarantined |
| Device A571992 Follow-up Reading | `rejected 400` (longitude -200), quarantined |
| Clinical Supply Shipment | `stored` |
| Minimal Data Payload | `stored` |
| Vaccine Shipment Southbound | `stored` |
| Entity and Device Name | `rejected 400` (no `DeviceId`), quarantined |

A `stored` sample passes when the job outcome is `stored`, or `duplicate` (shown as *already stored*) on a re-run. For the two sentinel samples the run also fetches the stored reading and checks the transform itself: `probe_temperature` must be null and `probe_temperature_sentinel` present (shown as *transform checked*), so a pass means the mapping is right, not only that something was stored. A `rejected 400` sample passes on exactly a 400 whose answer says the body was quarantined. Anything else (`conflict`, `429`, a failed or unfinished job, a missing flag, a body not quarantined) fails and shows what happened. When the evidence an expectation needs can't be had (the stored reading can't be fetched, or the API's answer doesn't say whether it quarantined the body), the sample is *not verified*: neither a pass nor a fail, counted separately.

### Batch limits

The request timeout is long (60 s on Render) so a send can wait out a sleeping API, which means it can't bound a batch on its own. **Send all samples**, **Simulate a trip** and **Burst** stop sending after 2 failures in a row (timeouts, network errors or 5xx answers) or 120 s, whichever comes first. The 120 s limit also cancels requests still in flight (`not finished: stopped at the batch limit`), including the job-status polls and the lookups after the sends. The 3 s follow window after the last send cancels status requests still waiting on an answer too, and keeps each job's last known state (the stored readings a sample run checks, the shipment after a trip), so a batch can't run past it. Jobs are polled at most 4 at a time, starting at 300 ms and backing off to 1.5 s, so following a trip stays a trickle of reads; the API also gives reads their own rate-limit bucket, so polling can't spend the webhook's quota. The rest show as `failed` with `not sent: stopped after …`, and the results keep everything that did go out.

## Simulate a trip

The trip form generates N full Tive payloads (every field the single-reading form sends) for one device on one shipment (`TRIP-<seed>`), and sends them one after another. Unlike the single-reading form, which lets anything through to exercise validation, a trip is meant to be valid data, so it refuses an IMEI that isn't 15 digits or a device name that is empty, over 255 characters or holds NUL:

| Field | Default | Meaning |
|---|---|---|
| Device ID (IMEI) | `864475040512345` | `DeviceId`, `Shipment.DeviceId` |
| Device name | `TRIP-001` | `DeviceName`, `EntityName` |
| Readings | `10` | 1–50 |
| Interval (minutes) | `15` | 1–1440; timestamps are this far apart and the last is now (to the second) |
| Start / end latitude, longitude | Boston `42.3601, -71.0589` → Atlanta `33.749, -84.388` | positions are interpolated linearly with ±0.002° jitter |
| Base temperature (°C) | `5` | temperature drifts around it by at most ±1 °C |
| Include a temperature excursion | off | three consecutive readings mid-trip at 8.5–10.5 °C (fewer on a shorter trip) |
| Seed | the time of the request | the same seed and end time give the same payloads; the seed used is shown with the results |

Each reading also gets a probe temperature just below the main one, humidity drifting within 20–80 %, light 0 lux except when the box is opened at the first and last reading, accelerometer noise around 1 g, a battery that only goes down, cellular `Dbm` between -115 and -65 with a matching `SignalStrength`, and a location method that is mostly `gps` (3–15 m, source `gnss`), sometimes `wifi` (15–60 m, `skyhook`, 3–8 access points) and occasionally `cell` (300–2000 m, 2–4 towers). The form is checked before anything is sent, since a trip is meant to produce valid data; invalid fields answer 400 with every problem listed.

Jobs are followed as for **Send all samples**. The results show counts (stored, already stored, conflict, rejected, rate limited, failed, still queued or unknown), one row per reading (excursion rows highlighted), and how many readings `GET /api/shipments/TRIP-<seed>/readings` returns for the shipment.

## Burst

**Send burst** sends 1–200 (default 50) distinct generated readings for device `356938035643809`, ten requests in flight at a time, to show the API's rate limiting and queueing. Jobs are not followed one by one: the answer names the last accepted job, and the page follows that one to reload the lists and the pipeline panel once the queue has drained. The summary shows how many requests were sent out of those asked for, how many answers were 202, 429 and anything else, how many were skipped because the batch stopped (with the reason), the first other answer, the min / median / max latency of the requests actually sent, and the total time.

## Quarantine

The **Quarantine** section lists the latest 10 entries from `GET /api/quarantine`: stage (`validation`, `transform`, `conflict` or `dead_letter`), reason, IMEI, how many times the payload was received, when it was last received, and when it was replayed. Each opens to the stored body, fetched from `GET /api/quarantine/:uuid` when the row is first opened, since the list leaves bodies out.

**Replay** asks this server to call `POST /api/quarantine/:uuid/replay` with the key; the page then follows the replay's job live, like a single send, and shows the PAXAFE tabs when it's stored. A payload that is still invalid shows `rejected · 400` with the validation message; `404 not_found` and `409 not_replayable` are shown the same way. Conflicts are kept for review and have no Replay button, and neither has a body the API had to change to store it (marked *sanitized* or *truncated*): replaying it would store data that was never sent.

## Latest stored readings

At the bottom, **Latest stored readings** lists the last 10 readings from `GET /api/readings`: device, time, temperature, coordinates, and when present the probe temperature, shipment ID and quality flags (for example `probe_temperature_sentinel`, `temperature_sentinel`, `temperature_from_fahrenheit`). Temperatures outside the 2–8 °C cold-chain range are colored. Each opens to tabs with its PAXAFE sensor and location documents.

The quarantine and readings lists load again after every send, replay or run, and once more when the run's last queued job settles. One **Refresh** button in the header reloads both lists and the pipeline panel, for changes made elsewhere, such as a curl to the API or the API recovering a failed job, without a page reload clearing the forms.

## Downloading the PAXAFE JSON

Under each stored reading's PAXAFE documents (after a send, and in Latest stored readings) are download links for the JSON the API stored. The tabs above them already show it:

- **Download JSON** saves both documents as `paxafe-<uuid>.json`: `{ "paxafe_sensor": …, "paxafe_location": … }`.
- **Download sensor** and **Download location** save one document each (`?doc=sensor` or `?doc=location`).

The app fetches the reading from the API with its key, so the browser never sees the key.

## Inspecting results without the app

The same API endpoints the page uses, with the same key (see the `iot-api` README):

```sh
curl -s -H "x-api-key: $API_KEY" http://localhost:3000/api/jobs/tive-<64 hex>
curl -s -H "x-api-key: $API_KEY" 'http://localhost:3000/api/readings?limit=10'
curl -s -H "x-api-key: $API_KEY" http://localhost:3000/api/readings/<uuid>
curl -s -H "x-api-key: $API_KEY" 'http://localhost:3000/api/devices/863257063350583/readings'
curl -s -H "x-api-key: $API_KEY" 'http://localhost:3000/api/shipments/INV-45678%2FVACCINE-BATCH/readings?limit=50'
curl -s -H "x-api-key: $API_KEY" 'http://localhost:3000/api/quarantine?limit=20'
curl -s -H "x-api-key: $API_KEY" http://localhost:3000/api/quarantine/<uuid>
curl -s -X POST -H "x-api-key: $API_KEY" http://localhost:3000/api/quarantine/<uuid>/replay
```

The page's job lookups, readings and quarantine lists count against the same rate-limit bucket as its sends.

## Architecture

```
browser (React)  ──fetch──▶  iot-sender (Fastify)  ──x-api-key──▶  iot-api
                  same origin, Basic auth           API key stays here
```

- `client/` is the React app: `App.tsx` lays out the page, and one component per section (`SendPanel`, `RunPanels`, `Inspect`). `job.ts` follows a job with an `AbortController`, so a new send or unmounting stops the old polling. There is no router or state library.
- `src/` is the server. `app.ts` serves the built client from `dist/client` and these JSON routes:

| Route | Does |
|---|---|
| `GET /api/config` | form defaults, presets, trip defaults, limits and links |
| `GET /api/pipeline` | relays the API's pipeline health |
| `GET /api/status` | whether the API answers `/ready` within 5 s; asking also wakes a sleeping free-tier API |
| `POST /api/send` | builds a payload from `{ values, preset }`, posts it, answers `{ result, body }` without waiting for the job |
| `POST /api/resend` | posts `{ body }` byte for byte |
| `GET /api/jobs/:job_id`, `GET /api/readings`, `GET /api/readings/:uuid`, `GET /api/quarantine` | relays the API's answer; an API failure becomes 502 with its reason |
| `POST /api/quarantine/:uuid/replay` | replays and answers the result |
| `POST /api/samples`, `POST /api/trip`, `POST /api/burst` | run the batch server-side and answer the whole result |
| `GET /readings/:uuid/paxafe.json` | the PAXAFE documents, inline or as a download |

- `src/api-types.ts` holds the JSON shapes; the client imports it as types only, so no server code is bundled.
- POST bodies must be JSON, which a cross-site form can't send without a CORS preflight; cross-site POSTs are refused as well (see [Access](#access)).
- The page is served with a strict content security policy (`default-src 'self'`, no inline scripts or styles; the fonts are bundled). Bundles under `/assets/` are content-hashed and cached for a year; everything else is `no-store`.
- A reload doesn't resend anything: every action is a `fetch` from a button.

## Access

The app holds an API key and can push bursts of up to 200 readings, so the page, its assets and every API route sit behind HTTP Basic auth with one shared password (`SENDER_PASSWORD`; the user name is ignored). The password is compared as a SHA-256 digest in constant time. `/health` stays open for the host's health check. Because browsers resend Basic credentials automatically, a page on another site could otherwise post through the app, so a POST whose `Sec-Fetch-Site` isn't `same-origin` (or whose `Origin` names another host) is refused with 403; clients that send neither header, such as curl, are unaffected. Use a long random password: there is no lockout, and anyone who has the password can send with the app's key.

The sender uses the API's one key, so its traffic, bursts included, shares the rate-limit bucket real Tive deliveries would use. Point it only at a non-production API.

## Docker

The [Setup](#setup) commands build and run the image. The image is multi-stage on `node:26-slim`: it builds the server with `tsc` and the client with `vite build`, then runs `node dist/server.js` as the `node` user with production dependencies only, `dist/` (the server, and the client in `dist/client`) and `samples/`. React, Vite and Tailwind are build-time dependencies and aren't in the runtime image. It sets `HOST=0.0.0.0` and `PORT=3001`; a platform's own `PORT` (Render's, for example) overrides it.

## Deployment

The API repo's Render Blueprint (`render.yaml` in `iot-api`) deploys this app as a Docker web service built from this repo, next to the API. Set on the service:

| Variable | Value |
|---|---|
| `API_URL` | the API service's public URL |
| `API_KEY` | set by the Blueprint from the API's `TIVE_API_KEY` |
| `SENDER_PASSWORD` | generated by the Blueprint; read it from the service's environment tab |
| `REQUEST_TIMEOUT_MS` | `60000`, so a send that reaches a sleeping API waits for it to wake instead of timing out |
| `HOST`, `PORT` | leave unset: the image sets `HOST=0.0.0.0`, and Render injects `PORT` |

Render checks `GET /health`.

## Development

With Docker only, run the tests in a Node 26 container. The anonymous `/app/node_modules` volume keeps its Linux packages out of your checkout:

```sh
docker run --rm -v "$PWD":/app -v /app/node_modules -w /app node:26-slim sh -c 'npm ci && npm test'
```

With Node 26 installed, `npm run dev` starts both halves with live reload: the server restarts on changes under `src/` (`tsx watch`), and Vite serves the client on http://localhost:5173 with hot module replacement, keeping the page's state across edits. Vite proxies `/api` and `/readings` to the server on `PORT` (default 3001) and signs in with `SENDER_PASSWORD` from `.env`, so there's no password prompt while developing. It signs in only while Vite listens on loopback; with any other `VITE_HOST` the browser asks for the password as usual, unless you set `DEV_PROXY_SIGN_IN=true`, which is safe only when nothing but your machine can reach the port.

The same in Docker, joined to the API's compose network and serving the dev page on port 3001. Vite has to listen on all interfaces inside the container, so the port is published on 127.0.0.1 only and `DEV_PROXY_SIGN_IN=true` opts back in to the proxy's sign-in:

```sh
docker run --rm -it --network iot-api_default -p 127.0.0.1:3001:3001 -v "$PWD":/app -v /app/node_modules -w /app \
  --env-file .env -e API_URL=http://api:3000 -e PUBLIC_API_URL=http://localhost:3000 \
  -e PORT=3002 -e VITE_PORT=3001 -e VITE_HOST=0.0.0.0 -e DEV_PROXY_SIGN_IN=true node:26-slim sh -c 'npm ci && npm run dev'
```

Checks:

```sh
npm test          # server routes and client logic; no API needed (stubbed sender and a local HTTP test server)
npm run typecheck
npm run lint
npm run build
```

CI (`.github/workflows/ci.yml`) runs lint, typecheck, build and tests on Node 26 for every push and pull request, and builds the Docker image.
