# Live Heym browser acceptance

The separate [Live Heym E2E](../.github/workflows/live-heym-e2e.yml) workflow follows
pi-desktop's live-provider lane: manual dispatch, weekly Tuesday 04:23 UTC, and
relevant PRs. Keep it non-required because public service availability and rate
limits are external. No provider credentials or paid fallback are used.

Run locally from an isolated checkout with the pinned Node and Bun versions:

```sh
bun install --frozen-lockfile
bunx playwright install --with-deps chromium
make build
make e2e-heym
```

The runner launches the production Next.js server on an ephemeral loopback port
and a fresh headless Chromium context. It adds the public Heym A2A Agent Card
through the Agents dialog, selects the runtime, and sends three synthetic search turns
in one mounted session. It asserts actual discovery and JSON-RPC success through
the proxy, distinct message IDs, one send per turn, rendered replies, retained
transcript, and idle composer state. If Heym returns a context ID, the next
request must carry it; the report records how many continuity checks ran.
The picker must stay within the viewport. Each search must render a readable result count
or empty state instead of the raw JSON envelope. The public search service can return zero
matches; this does not prove semantic conversation memory or persistence across reloads.

No browser route interception, fabricated output, account credentials, or
application-only hooks are used. Only synthetic prompts go to Heym. Screenshots
and a small status report are written to `e2e-artifacts/heym/` and uploaded
even on failure (14 days). No raw request bodies, profiles, or server logs are
uploaded. An unreachable preflight is explicitly reported as external-unavailable
and exits nonzero, not as passing acceptance. The production proxy's own failures
after a successful preflight fail the check. The app and browser are disposed
after the run.

The screenshot sequence is `00a-startup.png`, `00b-agents-dialog.png`,
`00c-agent-configuration.png`, `00d-agent-saved.png`,
`00e-runtime-selection.png`, `01-ready.png`, then `02-turn.png`, `03-turn.png`
and `04-turn.png`. A browser failure also attempts `failure.png`.
The report lists the screenshots actually captured.

The existing `node tests/e2e/agent-proxy.mjs` remains a separate HTTP-level
routing/security proof. This browser test covers JSON-RPC only; remote AG-UI,
A2A HTTP+JSON, cancellation, authenticated remote browser flows and persistent
A2A recovery remain outside its scope.
