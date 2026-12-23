# iot-sender

Mock Tive sender: a small web form that sends one generated Tive webhook reading to the Integration API (`iot-api`) per submit and shows the API's answer.

The browser only talks to this server. On **Send**, the server builds a full Tive payload from the form, posts it to the API with the API key it holds, and renders the result. There is no client-side JavaScript.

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
| Temperature (°C) | `Temperature.Celsius` (`Fahrenheit` is computed from it) |
| Humidity (%) | `Humidity.Percentage` |
| Battery (%) | `Battery.Percentage` (with `Estimation: "N/A"`, `IsCharging: false`) |
| Latitude / Longitude | `Location.Latitude` / `Location.Longitude` |

- The defaults are the example in `tive-incoming-schema.json`. **Reset to defaults** reloads them.
- `EntryTimeEpoch` (milliseconds) and `EntryTimeUtc` are the time you press Send, so every submit is a new reading, not a duplicate.
- Leaving temperature, humidity or battery blank sends `null` for that reading (`Temperature.Celsius: null`, `Humidity: null`, `Battery: null`).
- Every other field (cellular, accelerometer, light, address, location method, accuracy, shipment) is a fixed value from the schema's example.
- The form only checks that required fields are filled in and numbers are numbers. Ranges are not checked: an out-of-range latitude or a 14-digit IMEI is sent as entered, so you can see the API's `400`.

## Results

The page keeps your values and shows the outcome and the JSON that was sent:

| Outcome | When | Detail |
|---|---|---|
| `accepted` | 202 | the full `job_id` |
| `rate_limited` | 429 | the `Retry-After` value |
| `rejected` | any other HTTP response | the body's `error`, plus its `message` when present (for example `validation_failed: /Location/Latitude must be <= 90`) |
| `failed` | timeout or network error | `timeout after N ms` or the error |

## The form is public

There is no login. Anyone who can reach the form can push readings into the pipeline, signed with the shared `TIVE_API_KEY`, and their submits count against that key's rate-limit bucket, the same one real Tive deliveries use. Point it only at a non-production API with its own key.

## Development

```sh
npm test          # no API needed (stubbed sender and a local HTTP test server)
npm run typecheck
npm run lint
```
