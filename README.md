# iot-sender

Mock Tive sender: posts Tive webhook payloads to the Integration API (`iot-api`) one at a time and prints the outcome of each, then a summary table.

## Setup

Requires Node 26 and a running Integration API (see the `iot-api` README: `docker compose up`).

```sh
npm ci
cp .env.example .env     # set TIVE_API_KEY to the API's TIVE_API_KEY
npm run build
npm run send             # sends data/sample-tive-payloads.json
npm run send -- --file ./my-payloads.json
```

`npm run send` reads `.env` if present; variables already set in the environment win.

| Variable | Meaning |
|---|---|
| `API_URL` | Integration API base URL, `http:` or `https:` (for example `http://localhost:3000`) |
| `TIVE_API_KEY` | Sent as `x-api-key`; must match the API's key. Never printed. |
| `REQUEST_TIMEOUT_MS` | Per-request timeout in milliseconds (at least 1) |

An invalid or missing variable stops the CLI with exit code 1 and names the variable.

## Payload file

`--file` takes a path relative to the current directory; the default is the bundled `data/sample-tive-payloads.json`. The file must have the shape of the provided samples:

```json
{ "description": "...", "payloads": [{ "name": "...", "description": "...", "payload": { "DeviceId": "...", "...": "..." } }] }
```

Only each entry's `payload` is sent. A file of any other shape stops the CLI with exit code 1.

## Output

One progress line per payload, then a table and the totals:

```
Sending 13 payloads to http://localhost:3000/api/webhook/tive
[1/13] accepted 202 tive-581686bd…a3f9 (84 ms)
[2/13] rejected 400 validation_failed (12 ms)
...
| #  | Name                          | Device          | EntryTimeEpoch | Outcome  | Status | Detail            | Duration (ms) |
|----|-------------------------------|-----------------|----------------|----------|--------|-------------------|---------------|
| 1  | Standard Temperature Shipment | 863257063350583 | 1739215646000  | accepted | 202    | tive-5816…        | 84            |
...

Succeeded: 7   Rejected: 6   Rate-limited: 0   Failed: 0
```

| Outcome | When | Status / Detail |
|---|---|---|
| `accepted` | 202 | the full `job_id` |
| `rate_limited` | 429 | the `Retry-After` value |
| `rejected` | any other HTTP response | the status code and the body's `error` (for example `401` / `unauthorized`) |
| `failed` | timeout or network error | `—` / `timeout after N ms` or the error |

Payloads are sent sequentially: this is a verification tool, not a load generator. A failed request is recorded and the run continues. The exit code is 0 only when every payload was accepted, so the CLI can gate scripts.

**The bundled sample file deliberately contains invalid payloads** (out-of-range coordinates, numbers sent as strings, a missing `DeviceId`, a seconds-valued `EntryTimeEpoch`), so with it some `400 validation_failed` rejections and exit code 1 are expected. Sending it twice also shows the API's idempotency: the second run gets 202 with the same `job_id`s.

## Development

```sh
npm test          # unit tests, no API needed (they use a local HTTP test server)
npm run typecheck
npm run lint
```
