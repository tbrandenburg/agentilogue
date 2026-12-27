# ADR 0003: Codex native MCP Apps run behind an app-owned gateway

**Status:** Proposed (awaiting maintainer acceptance of the decisions below)
**Date:** 2026-12-27
**Related:** [Issue #147](https://github.com/tbrandenburg/agentilogue/issues/147), [Issue #143](https://github.com/tbrandenburg/agentilogue/issues/143), [Issue #148](https://github.com/tbrandenburg/agentilogue/issues/148), [spike report](../spikes/issue-143-codex-mcp-apps.md), [ADR 0001](0001-agent-integration-lanes.md)

## Context

The merged #143 spike (real `codex-cli 0.180.0`) showed that Codex App Server renders MCP Apps natively but is not an authorization boundary: any client may use any live `threadId`, `mcpServer/tool/call` ignores `_meta.ui.visibility` and tool existence, `mcpServer/resource/read` needs no thread, `thread/unsubscribe` does not stop calls, **app-initiated calls raise no approval**, and `turn/interrupt` leaves the `mcpToolCall` item without `item/completed`. Model-initiated calls do raise `mcpServer/elicitation/request`, which the spike auto-answered. This ADR fixes the boundary for a future production lane (#148 does the rendering). It is a design plus opt-in proof; nothing is enabled in production and the Codex ACP, opencode ACP and AI SDK lanes are untouched.

## Decision

Keep **one small app-owned gateway** between the browser and `codex app-server`. Codex owns the MCP connection and model turn; the gateway owns every authorization decision. The browser never learns or supplies a thread id, never sends arbitrary JSON-RPC, and the gateway exposes only: start a turn, poll, resolve approval, interrupt, end, plus the three `McpAppsRemoteHost` methods (`mcp-apps/read-resource`, `resources/read`, `tools/call`). Host requests are parsed with strict schemas, so injected `threadId`/`originCallId` fields are rejected, not forwarded.

| Concern             | Selected boundary                                                                                                                                                                                                                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity            | Session = opaque random token <-> one thread <-> the browser origin that created it. The request must pass the existing `isTrustedLocalRequest` origin guard and present the same origin. Unknown, expired, ended and foreign sessions give one identical 403.                     |
| Lifetime and limits | Fixed TTL 15 min from session start (not extended by activity), at most 8 live sessions (429), expiry unsubscribes the thread and denies open approvals. Request body <= 64 KiB (413), tool arguments <= 16 KiB (413), response <= 1 MiB (502).                                    |
| App-initiated calls | Only tools visible to `app` per `mcpServerStatus/list`. Each call becomes a **pending approval** the user resolves; nothing runs before `accept`. Decline, timeout (60 s) and session end are explicit denials (403).                                                              |
| Elicitation         | Model-initiated `mcpServer/elicitation/request` for an owned thread becomes a pending approval; the turn waits for the user. Requests for unknown threads or other methods get a JSON-RPC error. Never auto-accepted or auto-declined (timeout declines, recorded).                |
| Approval data shape | `{ id, kind: "app-tool-call" \| "elicitation", prompt, server, tool?, arguments? }`, matching assistant-ui's tool-call `approval: { id, prompt }`. API: `session/poll` lists, `approval/resolve { id, decision }` resolves once (replay or foreign id: 409).                       |
| Interrupted calls   | Terminal outcomes are explicit: `interrupted - outcome unknown` (turn interrupted, item never completed), `disconnected - outcome unknown` (child exited), `timed-out - outcome unknown`, `no completion event - outcome unknown`. Never reported as success or failed.            |
| Resource policy     | Only `ui://` URIs declared by a tool's `_meta.ui.resourceUri` with MIME `text/html;profile=mcp-app`. CSP is validated (known keys, plain `https://` origins) or the read is refused; `permissions` (camera etc.) are dropped, never granted.                                       |
| Credentials         | The opt-in caller owns the single `auth.json` copy (`credential-home.ts`: 0700 dir, 0600 file, removed on exit/SIGINT/SIGTERM/errors). The server never sees the source path; the child gets an env allow-list (no ambient `OPENAI_API_KEY`) and a disposable `HOME`/`CODEX_HOME`. |
| Gating              | Unchanged: `*.spike.ts(x)` files exist only when `AGENTILOGUE_SPIKE_CODEX_MCP_APPS=1` at dev/build time; real turns also need `AGENTILOGUE_SPIKE_CODEX_REAL_TURN=1`. A production lane must move this module and add its own flag.                                                 |

`end` always invalidates the token first; if `thread/unsubscribe` then fails it returns `unsubscribed: false` with the reason (the thread may stay subscribed in Codex, but no token can reach it). Ending or expiring a session before `turn/start` has answered still interrupts the turn as soon as its id arrives.

Trust model is unchanged from ADR 0001: trusted local single user. Origin binding stops other web origins and mixes between sessions, not another local process.

## Decisions awaiting maintainer acceptance

Recommended choices, recorded because the maintainer could not be asked.

1. **Identity.** Recommended: token + origin binding on top of the existing trusted-local guard. Rejected: cookies or new auth infrastructure (out of scope, no caller authentication in the product), exposing the thread id to the browser (turns Codex's missing ownership into a browser-visible capability), a per-tab nonce (the same token already is one).
2. **Approval policy for app-initiated calls.** Recommended: approve every call, every time. Rejected: auto-accept (Codex itself never asks, so this would silently grant the widget model-equivalent power), per-tool "always allow" memory (needs persistence and revocation UI; revisit after real usage), static allow-list only (does not involve the user).
3. **Elicitation handling.** Recommended: surface every elicitation, wait for the user, decline on timeout. Only decisions are supported (`content: null`); an elicitation whose `requestedSchema` has required fields is declined automatically (`unsupported-form`, recorded in the outcome) rather than accepted with empty content. Pending approvals are capped at 5 per session (429), `tool_params` shown to the user are capped at 4 KiB (larger requests are refused), and a turn ending declines only its own elicitations (`turn-ended`); app-initiated approvals survive until resolved, timeout or session end. Rejected: auto-accept or fixed server-wide policy (the spike), silently declining unknown kinds.
4. **Interrupted-call semantics.** Recommended: the tool outcome is `unknown`, never `failed` or `completed`, with the reasons above; the UI shows it as terminal. Rejected: inferring failure from `turn/completed: interrupted` (the tool may have side effects), waiting for an `item/completed` that never arrives.
5. **Credential ownership.** Recommended: caller-owned single copy per run as implemented; production must not copy the user's `~/.codex/auth.json` at all and should point `CODEX_HOME` at the user's own authenticated profile or an operator-provisioned API key. Rejected: server-side copying, long-lived copies under `/tmp`, passing the source path to the server.
6. **Limits.** Recommended values above (TTL 15 min, 8 sessions, 64 KiB / 16 KiB / 1 MiB, approval timeout 60 s). Rejected: unbounded defaults.
7. **CSP.** Recommended: validate and drop `permissions` (done). Alternative: pass through unchanged and rely on assistant-ui's frame; it is simpler but trusts the MCP server's metadata.

## Consequences

- The boundary grows the handwritten spike source from 724 to 1,188 lines (`wc -l`: client 144, approvals 52, credential-home 52, gateway 278, http 123, policy 100, process-stop 47, turn 200, demo 176, page 10, route 6), about +460 net. With the #148 Thread integration (projection 102, hook 158, demo shrinks to 17) the total is 1,293 lines, about +570 net, for authorization and teardown that Codex does not provide; assistant-ui and Codex supply everything else. This exceeds the ~300 net LOC challenge threshold.
- #148 renders these approvals through the stock assistant-ui tool-approval path inside the regular `Thread` (`approval: { id, prompt }`, `onRespondToToolApproval`), no custom buttons. #148 depends on this ADR being accepted: if the maintainer changes identity, approval or elicitation policy, the #148 hook and projection follow.
- Evidence and commands: [spike report, #147 section](../spikes/issue-143-codex-mcp-apps.md#issue-147-boundary-proof).
