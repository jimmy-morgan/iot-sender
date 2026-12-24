# iot-sender

Mock Tive sender: a small web form that sends one generated Tive webhook reading to the Integration API (`iot-api`) per submit and shows the API's answer, what the worker did with it, and the latest stored readings.

The browser only talks to this server. On **Send**, the server builds a full Tive payload from the form, posts it to the API with the API key it holds, follows the job and renders the result. All API calls are made server-side; the key never reaches the browser. There is no client-side JavaScript.

## Setup

Requires Node 26 and a running Integration API (see the `iot-api` README: `docker compose up`).

```sh
npm ci
cp .env.example .env     # set TIVE_API_KEY to the API's TIVE_API_KEY
npm run build && npm start
```

Then open http://localhost:3001. For development, run `npm run build -- --watch` beside `npm run dev`.

`npm start` and `npm run dev` read `.env` if present; variables already set in the environment win.

| Variable | Meaning |
|---|---|
| `HOST` | Listen address; `0.0.0.0` makes the form reachable from other machines |
| `PORT` | Listen port (for example `3001`) |
| `API_URL` | Integration API base URL, `http:` or `https:`. A path prefix is kept: `https://host/ingest` posts to `https://host/ingest/api/webhook/tive` |
| `TIVE_API_KEY` | Sent as `x-api-key`; must match the API's key. Never shown or logged. |
| `REQUEST_TIMEOUT_MS` | Per-request timeout in milliseconds (at least 1) |

An invalid or missing variable stops the server with exit code 1 and names the variable.

## The form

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
- The defaults are the example in `tive-incoming-schema.json`. **Reset to defaults** reloads them and clears the preset.

### Presets

The links at the top fill the form (`GET /?preset=<name>`); you still press **Send**. Values the form doesn't show are carried with the preset, so they still apply after you edit the visible fields.

| Preset | Fills | Expects |
|---|---|---|
| Valid cold chain (`valid-cold-chain`) | the schema example | `stored` |
| Zero readings (`zero-readings`) | 0 °C, 0 % humidity, 0 lux | `stored`, zeros kept, not nulls |
| Fractional accuracy and battery (`fractional-accuracy-battery`) | accuracy 0.4 m, battery 87.5 % | `stored`, 0.4 and 87.5 unchanged |
| Seconds timestamp (`seconds-timestamp`) | a 10-digit epoch, `1766491200` | `rejected · 400` |
| Invalid coordinates (`invalid-coordinates`) | latitude 95 | `rejected · 400` |

### Resend last payload

After a send, **Resend last payload** posts the exact JSON that was just sent again, byte for byte. The JSON is carried in the page and sent server-side with the key. Resending an accepted payload shows the duplicate message below, and nothing new is stored.

## Results

The page keeps your values and shows the outcome and the JSON that was sent:

| Outcome | When | Detail |
|---|---|---|
| `accepted` | 202 | the full `job_id` |
| `rate_limited` | 429 | the `Retry-After` value |
| `rejected` | any other HTTP response | the body's `error`, plus its `message` when present (for example `validation_failed: /Location/Latitude must be <= 90`) |
| `failed` | timeout or network error | `timeout after N ms` or the error |

After a 202 the server polls `GET /api/jobs/:job_id` every 300 ms for up to about 3 seconds and adds the job's outcome:

- `stored`, with the reading and device UUIDs and the reading's PAXAFE sensor and location JSON;
- `duplicate · this reading was already stored, nothing new stored`, when the worker found the reading already stored;
- `Duplicate: same job as the previous send, nothing new stored`, when the API returned a job ID this page already saw complete (a Resend, or a send with the same Timestamp and IMEI while the API still keeps the job). Only jobs that completed are remembered, and reloading the page forgets them;
- `Job failed: <reason>`, or `Still queued after 3 s` when the worker hasn't finished;
- `Result unavailable: <reason>` when the lookup itself fails (for example `rate_limited, Retry-After: 30`); the webhook result is still shown.

Below the form, **Latest stored readings** lists the last 10 readings from `GET /api/readings` (device, time, temperature and coordinates), each expandable to its PAXAFE JSON.

## Inspecting results without the form

The same read-only API endpoints the page uses, with the same key (see the `iot-api` README):

```sh
curl -s -H "x-api-key: $TIVE_API_KEY" http://localhost:3000/api/jobs/tive-<64 hex>
curl -s -H "x-api-key: $TIVE_API_KEY" 'http://localhost:3000/api/readings?limit=10'
curl -s -H "x-api-key: $TIVE_API_KEY" http://localhost:3000/api/readings/<uuid>
curl -s -H "x-api-key: $TIVE_API_KEY" 'http://localhost:3000/api/devices/863257063350583/readings'
```

The page's job lookups and readings list count against the same rate-limit bucket as its sends.

## The form is public

There is no login. Anyone who can reach the form can push readings into the pipeline, signed with the shared `TIVE_API_KEY`, and their submits count against that key's rate-limit bucket, the same one real Tive deliveries use. Point it only at a non-production API with its own key.

## Development

```sh
npm test          # no API needed (stubbed sender and a local HTTP test server)
npm run typecheck
npm run lint
```
