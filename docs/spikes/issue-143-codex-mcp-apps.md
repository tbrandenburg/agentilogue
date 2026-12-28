# Issue #143: Codex App Server + assistant-ui MCP Apps

**FINAL VERDICT: GO for a bounded production-design follow-up; NO-GO for shipping the spike itself.** A real authenticated Codex model turn proves the native path end to end: Codex emits an `mcpToolCall` item, the spike projects it to stock assistant-ui `mcp.app` data, and `McpAppRenderer` renders the app inline in Chromium with a working app-initiated tool call. Codex does not provide the authorization the widget host needs (visibility, URI binding, thread ownership, approval for app-initiated calls); all of that is app-owned policy that a production design must own. See follow-up #147 (secure native Codex runtime boundary: identity, approvals, interrupted items, credential lifecycle) and #148 (stock assistant-ui integration, depends on #147; includes observing `mcpAppUi`/`appContext` with a plugin- or connector-backed app).

## How production builds exclude the spike

The spike page and API route are files named `page.spike.tsx` / `route.spike.ts`. `next.config.ts` adds `spike.tsx`/`spike.ts` to `pageExtensions` **only when `AGENTILOGUE_SPIKE_CODEX_MCP_APPS=1` is set at dev/build time** (Next's `pageExtensions` option, see `node_modules/next/dist/docs/01-app/03-api-reference/05-config/01-next-config-js/pageExtensions.md`). Without the variable the config is unchanged and the files are not discovered, so they are absent from the route table, not merely gated. Verified: `make build` without the variable lists exactly `/`, `/_not-found`, `/api/agent`, `/api/agent-proxy/[...target]`, `/api/chat`, `/api/codex`; the e2e negative leg asserts this and that `next start` returns 404 for `GET /spikes/codex-mcp-apps` and `POST /api/spikes/codex-mcp-apps`. With the variable set, `make build` lists both routes. A runtime check of the same variable stays in the handler as defence in depth, and the real-turn endpoint additionally needs `AGENTILOGUE_SPIKE_CODEX_REAL_TURN=1` plus a caller-prepared `AGENTILOGUE_SPIKE_CODEX_DIR`.

Caveat: dev-generated route types in `.next/dev/types` can reference spike files when a flagged dev server ran, which breaks an unflagged `tsc`/`build` that finds them stale; delete `.next/dev` (the e2e negative leg does this before building).

## Versions

- `codex-cli 0.180.0` (`codex app-server`, stdio JSON-RPC; schema from `codex app-server generate-ts`); model `gpt-5.6-luna` (from `model/list`), API-key login
- `@assistant-ui/react` 0.16.0, `@assistant-ui/core` 0.3.46 (installed, frozen lockfile), Next 16.4.6, Bun 1.4.4, Node 24
- No released `react-codex` runtime exists in the installed `@assistant-ui/*` set (ai-sdk, core, generative-ui, next, react, react-a2a, react-ag-ui, react-markdown, store, tap); registry was not queried.

## What was built (all under spike paths, no new dependencies)

| File (`wc -l` after `make format`, 2026-12-27)                                                                        |     LOC |
| --------------------------------------------------------------------------------------------------------------------- | ------: |
| `lib/agent/codex-app-server-spike/client.ts`                                                                          |     131 |
| `lib/agent/codex-app-server-spike/credential-home.ts`                                                                 |      45 |
| `lib/agent/codex-app-server-spike/gateway.ts`                                                                         |     326 |
| `lib/agent/codex-app-server-spike/http.ts`                                                                            |      81 |
| `app/api/spikes/codex-mcp-apps/route.spike.ts`                                                                        |       6 |
| `app/spikes/codex-mcp-apps/demo.tsx`                                                                                  |     125 |
| `app/spikes/codex-mcp-apps/page.spike.tsx`                                                                            |      10 |
| **Handwritten source subtotal**                                                                                       | **724** |
| `next.config.ts` (conditional `pageExtensions`, in an existing file)                                                  |      +4 |
| `lib/agent/codex-app-server-spike/fixture-server.ts` (fixture)                                                        |      94 |
| tests: `gateway.test.ts` 186, `gateway.auth.test.ts` 204, `http.test.ts` 59, `tests/e2e/codex-mcp-apps-spike.mjs` 202 |     651 |

These are the #143 spike numbers; after #147 the handwritten source is 1,188 lines (ADR 0003 lists the files). This exceeds the repo's ~300 net LOC challenge. The gateway (policy, validation, real-turn projection and cleanup) is the largest file; the share attributable to authorization policy was not measured separately. The widget side is stock: `Tools({ mcpApp: McpAppRenderer({ host: McpAppsRemoteHost({ url, headers }) }) })`. No custom iframe, no copied sources, no parallel MCP client (Codex owns the MCP connection; the gateway only calls `mcpServerStatus/list`, `mcpServer/resource/read`, `mcpServer/tool/call`, `thread/start`, `turn/start`, `thread/unsubscribe`).

## Reproduce

```bash
bun install --frozen-lockfile
bun test lib/agent/codex-app-server-spike   # needs the `codex` binary, no credentials; auth tests print SKIP
node tests/e2e/codex-mcp-apps-spike.mjs     # leg 1 flag-on dev + Chromium; leg 3 flag-unset build (no spike routes) + next start => 404

# opt-in, real model turns (costs tokens; the credential file is copied once, never read)
AGENTILOGUE_SPIKE_CODEX_AUTH_E2E=1 AGENTILOGUE_SPIKE_CODEX_AUTH_SOURCE=$HOME/.codex/auth.json \
  bun test lib/agent/codex-app-server-spike/gateway.auth.test.ts
AGENTILOGUE_SPIKE_CODEX_AUTH_E2E=1 AGENTILOGUE_SPIKE_CODEX_AUTH_SOURCE=$HOME/.codex/auth.json \
  node tests/e2e/codex-mcp-apps-spike.mjs   # adds leg 2: real turn rendered in Chromium
```

## Verified with a real model turn (2026-12-27, codex-cli 0.180.0, `gpt-5.6-luna`)

Commands: the two opt-in commands above. Results: `gateway.auth.test.ts` 5/5 pass (~110 s); browser e2e all legs PASS (`spike/turn, mcp-apps/read-resource, tools/call, tools/call`). Screenshot `.playwright-mcp/issue-143-codex-real-turn.png` (not committed; no credentials in it).

1. **Real item shape.** Prompt: "Call the show_counter tool from the fixture MCP server once, then reply with the word done." Sanitized `item/completed` (ids shortened):

   ```json
   {
     "type": "mcpToolCall",
     "id": "exec-367f...",
     "server": "fixture",
     "environmentId": null,
     "tool": "show_counter",
     "status": "completed",
     "arguments": {},
     "appContext": null,
     "mcpAppResourceUri": "ui://fixture/counter.html",
     "mcpAppUi": null,
     "pluginId": null,
     "readOnlyHint": null,
     "result": {
       "content": [{ "type": "text", "text": "count=0" }],
       "structuredContent": { "count": 0, "tool": "show_counter" },
       "_meta": null
     },
     "error": null,
     "durationMs": 2
   }
   ```

   **Finding:** in 0.180.0 the resource URI arrived only in the legacy `mcpAppResourceUri`; `mcpAppUi` and `appContext` were `null` even though the tool descriptor has `_meta.ui.resourceUri`. The projection must read `mcpAppUi?.resourceUri ?? mcpAppResourceUri` (done; test asserts the URI, and `outcome.uriSource` records which field was used). Notification order: `turn/started`, `item/started` (agentMessage), `item/started` (mcpToolCall, `inProgress`, `result:null`), server request, `serverRequest/resolved`, `item/completed` (mcpToolCall), final agent message, `turn/completed`.

2. **Projection and inline render.** `runTurn()` projects the real item to `{toolCallId: item.id, toolName, serverId: item.server, resourceUri, output: item.result}`; the page builds the stock tool-call part with `mcp.app = {resourceUri, serverId}`. In Chromium the widget showed `result:{"count":0,"tool":"show_counter"}` (original `structuredContent` delivered via `forPart.output` only), the resource loaded via `mcp-apps/read-resource` through Codex's existing MCP connection, an authorized `increment` returned `count:1`, and the model-only tool was denied (`secret:denied`).
3. **Approval for model-initiated calls: Codex asks.** With no approval config, Codex sent a server request `mcpServer/elicitation/request` (`mode:"form"`, `serverName:"fixture"`, `_meta.codex_approval_kind:"mcp_tool_call"`, `tool_name`, `tool_params`, `persist:["session","always"]`, message `Allow the fixture MCP server to run tool "show_counter"?`). Answering `{action:"accept",content:null,_meta:null}` -> item `completed`. Answering `{action:"decline",...}` -> item `failed`, `error.message:"user rejected MCP tool call"`, turn still `completed`, no app part produced (tests assert both).
4. **Approval for app-initiated calls: Codex does not ask.** After a real turn, `mcpServer/tool/call` (via the gateway) succeeded with no server-initiated request (client records any such request; none recorded). Approval policy is therefore NOT equivalent: an app can invoke any `app`-visible tool the user never approved. Mitigation in the spike: visibility check only. A production design needs an explicit app-side prompt or per-tool allow-list.
5. **Cancellation.** `turn/interrupt` after the call started (and was approved) returned `{}`, `turn/completed` arrived with status `interrupted`, and **no `item/completed` was ever emitted for the `mcpToolCall`** (it remains `inProgress` from the stream's viewpoint). The fixture is not told to stop. A UI must treat the interrupted turn as the terminal state and mark the tool outcome unknown.
6. **Disconnect.** Killing `codex app-server` mid-turn rejects `runTurn` with "app-server disconnected; outcome unknown" (test passes).
7. **Isolation.** Each real turn creates its own thread and an opaque token bound server-side to that thread id (the browser never sees it); token A cannot act on B, an ended token fails closed (403). **Codex itself does not isolate**: a raw `mcpServer/tool/call` with another live thread's id succeeded (asserted).

## Acceptance criteria

| Criterion                                                                                                 | Result                                                                                                                                                                                 |
| --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One deterministic MCP App inline via stock assistant-ui; metadata + structured content only to the widget | **Verified with a real Codex-emitted `mcpToolCall`** (items 1-2). Caveat: the app-delivered `mcpAppUi`/`appContext` were null; URI came from the legacy field.                         |
| Authorized resource read + app tool call through the native connection                                    | **Verified** (item 2).                                                                                                                                                                 |
| Cross-session / unauthorized fail closed                                                                  | **Verified for the gateway** (item 7 plus unit/integration tests); **Codex does not fail closed** by itself.                                                                           |
| Approval, cancel, disconnect, cleanup, URI/CSP, isolation                                                 | Verified items 3-7; CSP is passed through, not validated (Limitations).                                                                                                                |
| Isolated, disabled by default, no arbitrary RPC proxy, lanes unchanged                                    | **Verified.** 404 when flag off (unit + production e2e), real-turn endpoint additionally needs an auth-source env, three host methods allow-listed via zod, no existing file modified. |
| GO/NO-GO, versions, footprint, limitations                                                                | This document.                                                                                                                                                                         |

## Native findings without a model (probed 2026-12-27, auth-free)

Reproduced by the real, auth-free tests in the `native Codex App Server behavior (raw, no gateway)` block of `gateway.test.ts`. Raw outputs from the original probe (`CODEX_HOME` containing only the fixture in `config.toml`; responses trimmed):

```text
modelOnlyTool  mcpServer/tool/call tool:"secret_model_only"
  -> {"result":{"content":[{"type":"text","text":"count=0"}],"structuredContent":{"count":0,"tool":"secret_model_only"}}}
unknownTool    tool:"nope" -> result, forwarded to the server
unknownServer  resource/read server:"evil" -> {"error":{"code":-32603,"message":"unknown MCP server 'evil'"}}
unknownUri     uri:"ui://fixture/other.html" -> result with contents (forwarded)
noThread       resource/read without threadId -> {"result":{"contents":[{"uri":"ui://fixture/counter.html",...
uuidNoThread   threadId:"00000000-0000-4000-8000-000000000000" -> {"error":{"code":-32600,"message":"thread not found: ..."}}
badthread      threadId:"nope" -> {"error":{"code":-32600,"message":"invalid thread id: ..."}}
otherThread    a second thread's id may call the tool -> result (no per-client ownership)
injectedOrigin originCallId:"x" -> result (not validated)
unsub          thread/unsubscribe -> {"result":{"status":"unsubscribed"}}
afterUnsub     tool/call on same thread -> result
```

Approval evidence: `client.ts` answers any server-initiated request (message with `id` and `method`) with a JSON-RPC error and records the method in `rejectedServerRequests`. For `mcpServer/tool/call` and `mcpServer/resource/read` none was recorded (asserted in the test), i.e. no approval request is raised for app-initiated calls. Approvals/elicitations during a real turn are exactly what this client would refuse; handling them is **approval-relevant** and out of scope here.

- `mcpServer/tool/call` **does not enforce tool visibility**: a tool declared `visibility:["model"]` was invoked, and an unknown tool name was forwarded to the server. App-side check against `mcpServerStatus/list` `_meta.ui.visibility` is mandatory.
- `mcpServer/resource/read` **does not require `threadId`** and does not bind a URI to a tool or `originCallId`: an undeclared URI and a call with a bogus `originCallId` were both forwarded. The gateway therefore allows only URIs declared by a tool descriptor's `_meta.ui.resourceUri`.
- Thread ids are validated (malformed or unknown ids error), but any connected client can use any live thread id: **thread ownership is entirely app-owned** (the gateway keeps token -> thread; the browser never sees the thread id).
- `thread/unsubscribe` returns `unsubscribed` yet the thread still accepts `mcpServer/tool/call` afterwards: cleanup must be enforced by dropping the app token (done and tested), not by trusting Codex.
- Unknown server names error (`unknown MCP server`). `mcpServerStatus/list` exposes tool `_meta` and resources, so descriptor-based policy is feasible.
- Resource `_meta.ui.csp` is returned and mapped to `McpAppResource.meta`; assistant-ui's SafeContentFrame applies it. CSP content is passed through, not validated beyond that.
- `mcpServer/tool/call` executes without an approval request (confirmed again on a real thread below). Model-initiated calls DO ask (see Verified); app-initiated calls bypass that, so the visibility check is the only gate.
- No cancel exists for `mcpServer/tool/call`. The spike client times out (15 s) and reports "outcome unknown"; it does not claim cancellation. App disconnect (process exit/close) rejects all pending requests with "outcome unknown" and rejects later calls (tested).

## Remaining limitations / not verified

1. `McpAppsRemoteHost` posts no thread id; identity is an `x-spike-session` header (opaque token). Needs a per-browser-session design in production; the origin guard reuses `isTrustedLocalRequest` (trusted-local only, same caveat as ADR 0001).
2. Only one fixture server/tool, one model, one run of each scenario; multiple servers, `environmentId` scoping, plugin/connector apps (`appContext`), hosted apps, and `preferredModelDisplayMode` are untested. `mcpAppUi` was null for a stdio fixture, so its non-legacy shape is unobserved.
3. `resources/list`, `openLink` policy, `sendMessage`, display modes and `updateModelContext` are not wired. Approval/elicitation is auto-answered by the gateway rather than surfaced to the user: the accept/decline decision is fixed server-wide per request, and only `mcpServer/elicitation/request` for server `fixture` and tool `show_counter` can be accepted; anything else is declined.
4. `turn/interrupt` leaves the tool item without a completion event; the fixture process is not cancelled. No cancel exists for `mcpServer/tool/call`; timeouts report "outcome unknown".
5. Sessions: cap of 8, no TTL; real turns are serialized (client-level approval handler). StrictMode in dev starts two sessions; the #148 hook ends the superseded one (asserted in the e2e). The shared `codex app-server` child respawns after spawn failure or exit. `end()` invalidates the token even when `thread/unsubscribe` fails.
6. No request/response size limits; CSP/permissions from `_meta.ui` are passed to the frame without validation; the default disposable directory is a fixed `/tmp/opencode` path (the real-model tests and e2e use `mkdtemp`, 0700, and delete it).
7. `next build` warns about dynamic filesystem tracing for the `spawn` in `client.ts`.
8. `CODEX_HOME` under `/tmp` prints a harmless helper-binary warning.

## Recommendation and smallest next step

GO to design a production lane; do not ship this spike. Follow-up #147: decide (a) per-browser-session identity and thread ownership beyond trusted-local, (b) a user-facing approval path that surfaces `mcpServer/elicitation/request` and also gates app-initiated tool calls (Codex does not), and (c) handling of interrupted tool items (no `item/completed`). Follow-up #148: integrate through stock assistant-ui, including observing `mcpAppUi`/`appContext` with a plugin- or connector-backed app. The spike stays out of production builds (see above) until #147 is resolved.

## Credential lifecycle and recovery (real-model mode)

- **Single owner: the opt-in caller** (`tests/e2e/codex-mcp-apps-spike.mjs` and `gateway.auth.test.ts`) via `lib/agent/codex-app-server-spike/credential-home.ts`. One copy per run: a `mkdtemp` 0700 dir `/tmp/opencode/codex-spike-auth-*` with `home/auth.json` (0600) copied, never read, from the source path. Non-auth legs never get a copy, and the dev server never receives the source path (it only gets `AGENTILOGUE_SPIKE_CODEX_REAL_TURN=1` and the prepared dir, and must not copy anything; it runs the child with `HOME=<dir>`, `CODEX_HOME=<dir>/home`).
- **Removal** runs on normal exit, SIGINT, SIGTERM, `uncaughtException` and `unhandledRejection`: stop children, wait 1 s, `rmSync` with retries, then throw if the directory still exists (cleanup failure is loud).
- **Tested for real:** with `AGENTILOGUE_SPIKE_CODEX_HOLD=1` the e2e pauses while holding the copy (dir present, `auth.json` present); `SIGINT` (exit 130, twice) and `SIGTERM` (exit 143) removed the dir and left no processes. The first SIGINT run exposed a bug (the real-turn dev server was not registered for shutdown and survived; fixed, then rerun clean). Uncaught-error and unhandled-rejection paths were exercised with a dummy file: dir removed. A hard kill of `bun test` itself is not separately signal-tested (same helper).
- **Hard kills (SIGKILL, power loss, OOM):** no handler can run. Recover with: `ls -d /tmp/opencode/codex-spike-auth-*`, then `shred -u /tmp/opencode/codex-spike-auth-*/home/auth.json` (best effort; on journaling/SSD filesystems `shred` is not a guarantee) and `rm -rf /tmp/opencode/codex-spike-auth-*`. Also look for orphaned `next dev` / `codex app-server` children started from the worktree (match by PID, not `pkill -f`). `/tmp` is not encrypted; treat a leftover dir as a leaked copy of the API key and rotate it if the machine is shared.
- **The original `~/.codex/auth.json` is never modified**, moved or read by the spike; it is only the source of `copyFileSync`.
- A real turn that times out, fails or is declined sends a best-effort `turn/interrupt` (if unfinished) and `thread/unsubscribe` (unless a session owns the thread); cleanup failures are logged.
- History: an earlier server-owned cleanup (exit/SIGTERM handlers in the Next server) did not run under `next dev` and left two dirs (no `auth.json` in them); it was removed in favour of caller ownership.
- Test note: the failing-unsubscribe case in `gateway.test.ts` wraps the real client in a small fake that overrides only `thread/unsubscribe`; everything else goes to the real `codex app-server`.

## CI note: what is skipped and why

- `gateway.test.ts` (and the raw-behavior block): need the real `codex` binary; skipped when `codex --version` fails (GitHub runners).
- `gateway.auth.test.ts`: needs real model access; prints SKIP unless `AGENTILOGUE_SPIKE_CODEX_AUTH_E2E=1` and `AGENTILOGUE_SPIKE_CODEX_AUTH_SOURCE` are set. No credentials are needed by default `make test` or CI.
- `tests/e2e/codex-mcp-apps-spike.mjs`: in no make target or workflow; leg 2 (real model) also needs the opt-in variables.
- No workflow, Makefile or package.json change was made by this spike (`git diff` of `.github`, `Makefile`, `package.json` is empty); only `next.config.ts` has a conditional addition that is a no-op when the variable is unset.

## Final validation (2026-12-27, codex-cli 0.180.0, @assistant-ui/react 0.16.0, Next 16.4.6, Bun 1.4.4, Node 24)

| Command                                                                                                                                                        | Result                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `make format`                                                                                                                                                  | all matched files use the correct format                                                                                                                               |
| `make lint`                                                                                                                                                    | no warnings in spike files (4 pre-existing elsewhere)                                                                                                                  |
| `bunx tsc --noEmit`                                                                                                                                            | clean (also after the e2e run)                                                                                                                                         |
| `make test` (no credentials)                                                                                                                                   | 215 pass, 0 fail, 32 files, 18.5 s; auth tests print SKIP                                                                                                              |
| `make build` (variable unset)                                                                                                                                  | succeeds; routes: `/`, `/_not-found`, `/api/agent`, `/api/agent-proxy/[...target]`, `/api/chat`, `/api/codex`; no spike routes                                         |
| `AGENTILOGUE_SPIKE_CODEX_AUTH_E2E=1 AGENTILOGUE_SPIKE_CODEX_AUTH_SOURCE=$HOME/.codex/auth.json bun test lib/agent/codex-app-server-spike/gateway.auth.test.ts` | 5 pass, 0 fail, 22.4 s                                                                                                                                                 |
| same env, `node tests/e2e/codex-mcp-apps-spike.mjs`                                                                                                            | 3 legs PASS (flag-on dev; real-model leg `spike/turn,mcp-apps/read-resource,tools/call,tools/call`; unflagged build has no spike routes and returns 404), exit 0, 34 s |
| secret scan of modified/untracked files and `.playwright-mcp` (`sk-`, `OPENAI_API_KEY`, `access_token`, `refresh_token`, `id_token`)                           | no hits                                                                                                                                                                |

After the runs: no `/tmp/opencode/codex-spike-auth-*` dirs and no spike `next`, `codex app-server` or fixture processes remained.

## Issue #147 boundary proof

Decision (Proposed): [ADR 0003](../decisions/0003-codex-native-mcp-apps-boundary.md). The spike module was evolved in place (still flag-gated, still absent from the production route table). It now resolves the security-relevant limitations above: sessions are bound to token + origin with a 15 min TTL and cap of 8; body/argument/response size limits; CSP validated and permissions dropped; app-initiated calls and model-initiated elicitations become user-resolved pending approvals (`session/poll`, `approval/resolve`) instead of being auto-answered; interrupted, disconnected and timed-out turns end with `... - outcome unknown`. Limitations 3 (approval auto-answer) and 6 (size limits, CSP validation) are closed; 1 (identity) is closed to the trusted-local level only.

Sessions have a fixed 15 min TTL from creation (activity does not extend it). `end` invalidates the token before calling `thread/unsubscribe`; if that call fails the response is `unsubscribed: false` with the reason and the token stays dead. Teardown waits for the app-server and dev-server process groups to exit (SIGKILL after a grace period) before the credential directory is removed.

Opt-in commands (costs tokens; the credential file is copied once, never read):

```bash
bun test lib/agent/codex-app-server-spike   # real codex binary, no credentials; credentialed file prints SKIP
AGENTILOGUE_SPIKE_CODEX_AUTH_E2E=1 AGENTILOGUE_SPIKE_CODEX_AUTH_SOURCE=$HOME/.codex/auth.json \
  bun test lib/agent/codex-app-server-spike/gateway.auth.test.ts --timeout 150000   # 5/5: elicitation waits for user, decline, ownership, interrupt, disconnect
AGENTILOGUE_SPIKE_CODEX_AUTH_E2E=1 AGENTILOGUE_SPIKE_CODEX_AUTH_SOURCE=$HOME/.codex/auth.json \
  node tests/e2e/codex-mcp-apps-spike.mjs   # servers on free ports in 8140-8199
```

Adversarial coverage (all real `codex app-server`, no mocks unless noted): foreign thread id injected in a host request (400), foreign origin / forged / ended / expired token (403), replayed or foreign approval id (409), model-only/unknown tool (403, no approval raised), oversized request (413, also over HTTP in the e2e), oversized arguments (413), disconnect after approval (502 `outcome unknown`), CSP injection (unit), session cap (429), TTL expiry unsubscribes. `turn.test.ts` drives the interrupt/disconnect/timeout state machine with hand-fed notifications (a test double); the same outcomes are asserted against a real model turn in the credentialed test. `credential-home.test.ts` proves 0700/0600 modes, removal on SIGTERM and SIGINT (real subprocess), the env allow-list, and that the source file is untouched.

Residual limits: origin binding is not caller authentication (another local process can forge `Origin`); rich elicitation forms are answered without content; a single shared `codex app-server` child serves all sessions; `mcpAppUi`/`appContext` remain unobserved with a stdio fixture.

## Issue #148: native Codex lane in the normal Thread

The flagged page `/spikes/codex-mcp-apps` now mounts the app's regular `Thread` (`components/assistant-ui/elements/thread.aui`, unchanged) instead of a demo list. Default is the no-model fixture path; `?mode=turn` (needs `AGENTILOGUE_SPIKE_CODEX_REAL_TURN=1`) sends the composer text as a real Codex turn (one turn per session, text capped at 2,000 characters).

- **Runtime decision:** `useExternalStoreRuntime` fed by the gateway's `session/poll`. `useLocalRuntime` was rejected: its `ChatModelAdapter` is a request/stream function, but pending approvals and app-initiated calls arrive after the turn result and are pushed by polling, which external-store state models directly. No new package; the projection is `app/spikes/codex-mcp-apps/projection.ts` (pure, unit-tested) plus a ~160-line hook.
- **MCP App:** `Tools({ mcpApp: McpAppRenderer({ host: McpAppsRemoteHost({ url, headers }) }) })`; the finished Codex item becomes a tool-call part with `mcp.app` and the tool result as `result`. The session token travels in a header function reading a ref.
- **Approvals:** stock path. Gateway approvals map to tool-call `approval: { id, prompt }` (default Allow/Deny pair) and `onRespondToToolApproval` calls `approval/resolve`. The assistant message must carry `status: requires-action` while any approval is pending, otherwise the Thread keeps its tool group collapsed and the user never sees the buttons (found with a real turn: the 60 s timeout then declined the call). Resolved approvals stay as receipts; approvals that vanish without a local answer show `resolution: "expired"`.
- **Outcomes:** a turn that ends with a tool item but no app renders a tool part with `isError` and the gateway's text (`... - outcome unknown`), never a success.
- **Lifecycle:** the hook ends the session on unmount and on `pagehide` (`fetch keepalive`); the e2e asserts the token is rejected afterwards. In fixture mode, dev StrictMode runs the start effect twice; the superseded run ends its own session as soon as the response arrives, so exactly one stays live (the e2e asserts starts minus ends equals 1).
- **Dependency:** #148 builds on the Proposed ADR 0003 and should not be merged before the maintainer accepts it.
- **Not changed:** ACP and AI SDK lanes, `lib/agent/codex`, copied assistant-ui sources, `package.json`. The flag mechanism is unchanged (the page, route and every new file are absent from a flag-unset build).

## Issue #152 review: findings and disposition

Handwritten authored LOC (runtime/transport/policy + UI, excluding tests/fixtures): 1,316 before, 1391 after.

| #   | Finding                                                  | Disposition                                                                                                                                                                                                                                                                                   | Evidence                                                                          |
| --- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 1   | Session cap ignored in-flight `thread/start`             | Fixed: slot reserved synchronously (`opening`), released in `finally`                                                                                                                                                                                                                         | `gateway.fake.test.ts` simultaneous starts, rejected start retry                  |
| 1b  | Lazy expiry / release ordering                           | Constrained: expiry stays lazy (swept on every request, no timer). Token is invalid before async cleanup by design; stale token, approval denial and unsubscribe tested                                                                                                                       | `gateway.fake.test.ts` expired token                                              |
| 2   | Body read buffered; `string.length` not bytes            | Fixed: byte-counted stream reader (stops at cap, ignores Content-Length) and `Buffer.byteLength` for argument/response caps. Response cap bounds the outbound serialized size only, not upstream allocation                                                                                   | `http.test.ts` multibyte/misleading length; `gateway.fake.test.ts` multibyte args |
| 3   | Model elicitation bypassed pending cap; late elicitation | Fixed: cap enforced in `approvals.ask`; late/over-limit elicitation declined                                                                                                                                                                                                                  | `approvals.test.ts`, `turn.test.ts` late elicitation                              |
| 4   | Real-turn predicate/prompt/early gateway                 | Fixed: one exact `=== "1"` predicate; prompt required (fixture fallback removed); request shape validated before a gateway exists                                                                                                                                                             | `http.test.ts` unset/empty/0/other, unsupported method                            |
| 5   | `readUi` trust boundary                                  | Fixed on return paths: same CSP/permission policy on `resources/read` and `mcp-apps/read-resource`, session re-checked after read. Constrained: authorization is still per declared descriptor of the requested server; single fixture/widget only, multi-widget/plugin claims remain blocked | `gateway.fake.test.ts` invalid CSP, alternate URI/server, end during read         |
| 6   | Turn timeout before turn id / ambiguous start failure    | Fixed: timeout sets the pending interrupt; transport timeout/disconnect on `turn/start` is `unknown`, only an RPC error is `failed`                                                                                                                                                           | `turn.test.ts` delayed id, ambiguous start                                        |
| 7   | Poll overlap / duplicate start / late start              | Fixed: one poll in flight, results ignored after teardown, start guard, late start after unmount ends the session. No hook unit test (no React test harness in repo); covered by the dev-leg browser e2e                                                                                      | `tests/e2e/codex-mcp-apps-spike.mjs`                                              |

Audit: RPC client, credential-home, process-stop and projection reviewed and KEPT (no deletions without added complexity). Authenticated legs: SKIP.
