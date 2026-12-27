# Issue #143: Codex App Server + assistant-ui MCP Apps

**Verdict: GO for a bounded production-design follow-up; NO-GO for enabling anything in this PR.** A real authenticated Codex model turn now proves the native path end to end: Codex emits an `mcpToolCall` item, the spike projects it to stock assistant-ui `mcp.app` data, and `McpAppRenderer` renders the app inline in Chromium with a working app-initiated tool call. Codex does not provide the authorization the widget host needs (visibility, URI binding, thread ownership, approval for app-initiated calls); all of that is app-owned policy, ~650 handwritten LOC in total.

Nothing is enabled by default. The experiment is gated by `AGENTILOGUE_SPIKE_CODEX_MCP_APPS=1` (route and page return 404 otherwise). **The flag is the only gate:** route and page remain in the production bundle (`next build` lists both); the e2e negative leg builds with the flag unset, runs `next start`, and asserts 404 for `GET /spikes/codex-mcp-apps` and `POST /api/spikes/codex-mcp-apps`. The real-model endpoint (`spike/turn`) additionally needs `AGENTILOGUE_SPIKE_CODEX_AUTH_SOURCE`. A shipping follow-up must remove the route from the build rather than rely on the flag.

## Versions

- `codex-cli 0.180.0` (`codex app-server`, stdio JSON-RPC; schema from `codex app-server generate-ts`); model `gpt-5.6-luna` (from `model/list`), API-key login
- `@assistant-ui/react` 0.16.0, `@assistant-ui/core` 0.3.46 (installed, frozen lockfile), Next 16.4.6, Bun 1.4.4, Node 24
- No released `react-codex` runtime exists in the installed `@assistant-ui/*` set (ai-sdk, core, generative-ui, next, react, react-a2a, react-ag-ui, react-markdown, store, tap); registry was not queried.

## What was built (all under spike paths, no new dependencies)

| File (`wc -l` after `make format`, 2026-12-27)                                                                        |     LOC |
| --------------------------------------------------------------------------------------------------------------------- | ------: |
| `lib/agent/codex-app-server-spike/client.ts` (stdio JSON-RPC, notifications, server requests)                         |     128 |
| `lib/agent/codex-app-server-spike/gateway.ts` (policy, host methods, real-turn projection)                            |     304 |
| `lib/agent/codex-app-server-spike/http.ts` (flags, origin guard, disposable CODEX_HOME)                               |      79 |
| `app/api/spikes/codex-mcp-apps/route.ts`, `app/spikes/codex-mcp-apps/{page,demo}.tsx`                                 |     141 |
| **Handwritten source subtotal**                                                                                       | **652** |
| `fixture-server.ts` (deterministic stdio MCP App fixture)                                                             |      94 |
| tests: `gateway.test.ts` 186, `gateway.auth.test.ts` 186, `http.test.ts` 57, `tests/e2e/codex-mcp-apps-spike.mjs` 178 |     607 |

This exceeds the repo's ~300 net LOC challenge. The gateway (policy, validation, real-turn projection and cleanup) is the largest file; the share attributable to authorization policy was not measured separately. The widget side is stock: `Tools({ mcpApp: McpAppRenderer({ host: McpAppsRemoteHost({ url, headers }) }) })`. No custom iframe, no copied sources, no parallel MCP client (Codex owns the MCP connection; the gateway only calls `mcpServerStatus/list`, `mcpServer/resource/read`, `mcpServer/tool/call`, `thread/start`, `turn/start`, `thread/unsubscribe`).

## Reproduce

```bash
bun install --frozen-lockfile
bun test lib/agent/codex-app-server-spike   # needs `codex` binary, no credentials; auth tests print SKIP
node tests/e2e/codex-mcp-apps-spike.mjs     # leg 1 flag-on dev + Chromium; leg 3 flag-unset next build + start => 404 (rebuilds .next)

# opt-in, real model turns (costs tokens; credential file is copied, never read, into a 0700 disposable CODEX_HOME that is deleted afterwards)
AGENTILOGUE_SPIKE_CODEX_AUTH_E2E=1 AGENTILOGUE_SPIKE_CODEX_AUTH_SOURCE=$HOME/.codex/auth.json \
  bun test lib/agent/codex-app-server-spike/gateway.auth.test.ts
AGENTILOGUE_SPIKE_CODEX_AUTH_E2E=1 AGENTILOGUE_SPIKE_CODEX_AUTH_SOURCE=$HOME/.codex/auth.json \
  node tests/e2e/codex-mcp-apps-spike.mjs   # adds leg 2: real turn rendered in Chromium
```

Without credentials, `gateway.auth.test.ts` and e2e leg 2 print a SKIP message and do nothing; CI therefore needs no secrets. Also skipped on CI: `gateway.test.ts` (needs the `codex` binary) and the e2e script is never part of `make test`.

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
5. Sessions: cap of 8, no TTL; real turns are serialized (client-level approval handler). StrictMode in dev starts two sessions (the first response is ignored). The shared `codex app-server` child respawns after spawn failure or exit. `end()` invalidates the token even when `thread/unsubscribe` fails.
6. No request/response size limits; CSP/permissions from `_meta.ui` are passed to the frame without validation; the default disposable directory is a fixed `/tmp/opencode` path (the real-model tests and e2e use `mkdtemp`, 0700, and delete it).
7. `next build` warns about dynamic filesystem tracing for the `spawn` in `client.ts`.
8. `CODEX_HOME` under `/tmp` prints a harmless helper-binary warning.

## Recommendation and smallest next step

GO to design a production lane, not to enable this spike. Smallest next step: a design issue deciding (a) per-browser-session identity and thread ownership beyond trusted-local, (b) a user-facing approval path that surfaces `mcpServer/elicitation/request` and also gates app-initiated tool calls (Codex does not), (c) handling of interrupted tool items, and (d) removal of the route from production builds. Until (a)-(d) are agreed, keep the spike off.

## Credential temp-home lifecycle (real-model mode)

- Opt-in only: `spike/turn` returns 404 (checked before any gateway or app-server is spawned) unless `AGENTILOGUE_SPIKE_CODEX_AUTH_SOURCE` is set.
- With `AGENTILOGUE_SPIKE_CODEX_AUTH_SOURCE` the server requires `AGENTILOGUE_SPIKE_CODEX_DIR` (it throws otherwise, so no fixed shared `/tmp` dir ever holds credentials). The caller creates that directory with `mkdtemp` 0700 and deletes it; the server only copies (never reads) the credential file into `home/auth.json` (0600), writes a fresh `config.toml`, and runs the child with `HOME=<dir>` and `CODEX_HOME=<dir>/home`.
- Server-owned cleanup was tried and dropped: a first version created its own `mkdtemp` root and removed it on child exit, process exit and SIGTERM, but under `next dev` the signal handler did not run when the e2e stopped the server and two temp dirs were left behind (found by the e2e assertion; a check showed no `auth.json` in them; deleted manually). Caller-owned deletion (`finally` in the e2e script and in `gateway.auth.test.ts`, which waits for the killed child and removes the dir with retries) is what is verified.
- A real turn that times out, fails or is declined sends a best-effort `turn/interrupt` (if unfinished) and `thread/unsubscribe` (unless a session owns the thread); cleanup failures are logged, not swallowed.
- Test note: the failing-unsubscribe case in `gateway.test.ts` wraps the real client in a small fake that only overrides `thread/unsubscribe`; every other request goes to the real `codex app-server`.

## CI note

`gateway.test.ts` and the raw-behavior tests need the real `codex` binary and are skipped when `codex --version` fails (e.g. GitHub runners). `gateway.auth.test.ts` and e2e leg 2 need `AGENTILOGUE_SPIKE_CODEX_AUTH_E2E=1` plus a credential source and are skipped with a printed message otherwise; they are not part of any make target.
