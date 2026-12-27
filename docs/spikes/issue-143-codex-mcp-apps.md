# Issue #143: Codex App Server + assistant-ui MCP Apps

**Verdict: CONDITIONAL GO for a bounded follow-up, NO-GO for enabling anything today.**
Rendering is proven natively with stock assistant-ui and almost no glue. Authorization is not provided by Codex: every guard below is app-owned policy that the spike had to add. The model-driven path (a real `turn/start` that emits an `mcpToolCall` item) was **not validated** (no model auth was used; see Limitations).

Nothing is enabled by default. The experiment is gated by `AGENTILOGUE_SPIKE_CODEX_MCP_APPS=1` (route and page return 404 otherwise). **The flag is the only gate:** the route and page remain in the production bundle (`next build` lists both). The e2e negative leg builds with the flag unset, runs `next start`, and asserts 404 for `GET /spikes/codex-mcp-apps` and `POST /api/spikes/codex-mcp-apps`. A shipping follow-up must remove the route from the build rather than rely on the flag. No existing lane was edited.

## Versions

- `codex-cli 0.180.0` (`codex app-server`, stdio JSON-RPC; schema from `codex app-server generate-ts`)
- `@assistant-ui/react` 0.16.0, `@assistant-ui/core` 0.3.46 (installed, frozen lockfile), Next 16.4.6, Bun 1.4.4, Node 24
- No released `react-codex` runtime was evaluated as available: none is in `node_modules/@assistant-ui/`; the installed set is ai-sdk, core, generative-ui, next, react, react-a2a, react-ag-ui, react-markdown, store, tap. Only registry-less repo inspection was done; re-check npm before a follow-up.

## What was built (all under spike paths, no new dependencies)

| File (measured with `wc -l` after `make format`)                                          |     LOC |
| ----------------------------------------------------------------------------------------- | ------: |
| `lib/agent/codex-app-server-spike/client.ts` (stdio JSON-RPC to `codex app-server`)       |     102 |
| `lib/agent/codex-app-server-spike/gateway.ts` (policy + 3 host methods)                   |     178 |
| `lib/agent/codex-app-server-spike/http.ts` (flag, origin guard, disposable CODEX_HOME)    |      64 |
| `app/api/spikes/codex-mcp-apps/route.ts`, `app/spikes/codex-mcp-apps/{page,demo}.tsx`     |     128 |
| **Handwritten source subtotal**                                                           | **472** |
| `fixture-server.ts` (deterministic stdio MCP App fixture)                                 |      81 |
| tests: `gateway.test.ts` 183, `http.test.ts` 44, `tests/e2e/codex-mcp-apps-spike.mjs` 129 |     356 |

The widget side is stock: `Tools({ mcpApp: McpAppRenderer({ host: McpAppsRemoteHost({ url, headers }) }) })`. No custom iframe, no copied sources, no parallel MCP client (Codex owns the MCP connection; the gateway only calls `mcpServerStatus/list`, `mcpServer/resource/read`, `mcpServer/tool/call`, `thread/start`, `thread/unsubscribe`).

## Reproduce

```bash
bun install --frozen-lockfile
bun test lib/agent/codex-app-server-spike          # real codex app-server + real fixture, no auth
node tests/e2e/codex-mcp-apps-spike.mjs            # leg 1: flag-on next dev + Chromium; leg 2: next build + next start, flag unset, expects 404 (rebuilds .next; logs in /tmp/opencode/codex-spike-e2e-*)
```

Evidence run: 13/13 spike tests pass, browser check and negative production leg PASS (`spike/start, read-resource, tools/call x2`). Screenshot: `.playwright-mcp/issue-143-codex-mcp-app.png` (not committed). The browser check shows the fixture App inline in the assistant-ui message, receiving the original `structuredContent` (`result:{"count":0,...}`), an app-initiated `increment` succeeding (`count:1`), and a model-only tool denied.

## Acceptance criteria

| Criterion                                                                                                 | Result                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One deterministic MCP App inline via stock assistant-ui, metadata + structured content only to the widget | **Partial: rendering proven with a spike-synthesised tool-call part, not a Codex-emitted `mcpToolCall`.** The tool-call part is built from the `show_counter` descriptor `_meta.ui` and a native `mcpServer/tool/call` result; `content` text is the part result, the full result (with `structuredContent`) goes only to the widget through `forPart.output`. A real model turn was not run. |
| Authorized resource read + app tool call through the native connection                                    | **Proven** natively (`mcpServer/resource/read`, `mcpServer/tool/call`) behind the gateway.                                                                                                                                                                                                                                                                                                    |
| Cross-session / unauthorized fail closed                                                                  | **Proven for the gateway** (tokens map to server-side thread ids; unknown/forged/ended token, unknown server, unknown or model-only tool, undeclared/non-`ui://` URI, `resources/list`, arbitrary methods: all 403/400). **Codex itself does not fail closed** (below).                                                                                                                       |
| Approval, cancel, disconnect, cleanup, URI/CSP, isolation                                                 | See below.                                                                                                                                                                                                                                                                                                                                                                                    |
| Isolated, disabled by default, no arbitrary RPC proxy, lanes unchanged                                    | **Proven.** 404 when flag off (unit test), no existing file modified, method allow-list of 3 via zod.                                                                                                                                                                                                                                                                                         |
| GO/NO-GO, versions, footprint, limitations                                                                | This document.                                                                                                                                                                                                                                                                                                                                                                                |

## Native findings against Codex 0.180.0 (probed directly, 2026-12-27)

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
- No approval is surfaced: `mcpServer/tool/call` executed directly with no approval request, so approval-policy equivalence with model-initiated calls is **not established** (those go through the turn approval flow). Treat app-initiated calls as an unapproved path; the visibility check is the only gate in the spike.
- No cancel exists for `mcpServer/tool/call`. The spike client times out (15 s) and reports "outcome unknown"; it does not claim cancellation. App disconnect (process exit/close) rejects all pending requests with "outcome unknown" and rejects later calls (tested).

## Limitations / unsupported

1. **No real model turn.** Isolated `CODEX_HOME` has no credentials (credentials were not read or copied). `ThreadItem.mcpToolCall` already carries `mcpAppUi{resourceUri, preferredModelDisplayMode}`, `appContext`, `result{content, structuredContent, _meta}`, so the mapping to a `tool-call` part with `mcp.app` looks direct, but streaming (`item/started`/`completed`) and `turn/start` approval were not exercised. Not a native-turn proof.
2. `McpAppsRemoteHost` posts no thread id; the spike carries identity in an `x-spike-session` header (opaque token). This needs a per-browser-session design in production; the origin guard reuses `isTrustedLocalRequest` and is trusted-local only (same caveat as ADR 0001).
3. `resources/list`, `openLink` policy, `sendMessage`, display modes, and `updateModelContext` are not wired (denied or assistant-ui defaults).
4. React StrictMode (dev) starts two sessions; the unused one is never ended (no TTL/eviction), though a cap of 8 live sessions returns 429. The shared `codex app-server` child is spawned lazily; a failed spawn or child exit resets it so the next request respawns. `end()` invalidates the token even if `thread/unsubscribe` fails and reports `unsubscribed:false` with the reason. The child gets an allow-listed env (`PATH`, `HOME`, `LANG`, `TMPDIR`, `NODE_ENV`, `CODEX_HOME`); non-JSON stdout lines are ignored.
5. `CODEX_HOME` under `/tmp` triggers a harmless Codex warning about helper binaries.
6. Single fixture server/tool; multiple servers, workspace isolation across projects, and `environmentId` scoping are untested.

## Recommendation

Rendering and the data plane need ~470 LOC of glue; the cost is the authorization layer. Follow up only if (a) a real authenticated turn is run in a disposable profile to confirm `mcpToolCall` items and approval behavior, (b) a per-session identity and thread-ownership design is agreed beyond trusted-local, and (c) the app-initiated-call approval gap is accepted or closed. Do not make Codex App Server a production lane before then.

## Known limitations not addressed (low severity)

- No request/response size limits on the host route or on resource HTML.
- CSP and permissions from `_meta.ui` are passed to assistant-ui's frame without app-side validation.
- Disposable directories use a fixed path under `/tmp/opencode` (override `AGENTILOGUE_SPIKE_CODEX_DIR`) rather than `mkdtemp`.
- `next build` warns "dynamic filesystem access causes tracing of the whole project" for the `spawn` in `client.ts`; must be addressed before shipping.

## CI note

The gateway and raw-behavior tests need the real `codex` binary. They are skipped when `codex --version` fails (e.g. GitHub runners) and run locally with `make test`.
