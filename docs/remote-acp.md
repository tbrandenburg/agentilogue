# Remote ACP status

**Status: blocked; no remote ACP connection is exposed by agentilogue.**

Issue [#137](https://github.com/tbrandenburg/agentilogue/issues/137) proposes a
named external connection using ACP's remote transport. This document records
the prerequisite review, not a feature or compatibility claim.

## Evidence reviewed

- The project lockfile installs `@agentclientprotocol/sdk` **1.7.0**. Its
  package exports experimental `./experimental/http-client` and
  `./experimental/ws-client` entry points. The installed declarations provide
  `createHttpStream` and `createWebSocketStream`, including HTTP headers and
  cookie-store options. These are concrete transport implementations, but
  they are experimental and were not validated against a remote agent here.
- The ACP transport RFD describes long-lived connection/session streams for
  HTTP, requires HTTP/2 and cookie handling, and says v1 does not replay
  messages emitted during disconnects. The RFD's implementation plan still
  calls for security hardening and reliability work. An SDK export alone does
  not establish interoperability or production suitability.
- The current assistant-ui ACP documentation describes an ACP v1 adapter over
  a single WebSocket, explicitly calls that transport custom, and notes that
  ACP remote transports are drafts. The documented `@assistant-ui/acp` package
  was not available from npm during this review (registry returned 404), so it
  is not an installable maintained runtime in this project's dependency set.
- The installed package set has no external remote-ACP integration, and no
  `goose` executable or configured remote ACP agent was available in this
  worktree. No real remote-agent interoperability run was performed.

## Reconsideration gate

Do not add an external ACP picker entry or implement a transport until a
version-pinned official client can be exercised against a real remote ACP
agent using the selected transport. That proof must cover isolated sessions,
ordered updates, permission request/response ownership, cancellation outcomes,
disconnect ambiguity, and transport security in the intended deployment.
Review HTTP/2 and cookie behavior, WebSocket origin handling, credentials,
redirects, SSRF, and proxy compatibility before choosing a browser or server
network boundary. Do not automatically replay prompts after a disconnect.

Any future support statement must name the tested SDK, transport/RFD revision,
agent, and capabilities. It must state that ACP v1 remote streams do not replay
missed in-flight events and describe the resulting recovery limits.

## References

- [ACP Streamable HTTP and WebSocket transport RFD](https://agentclientprotocol.com/rfds/streamable-http-websocket-transport)
- [ACP RFD lifecycle updates](https://agentclientprotocol.com/rfds/updates)
- [assistant-ui ACP adapter README](https://github.com/assistant-ui/assistant-ui/blob/main/packages/acp/README.md)
- [Official TypeScript SDK](https://www.npmjs.com/package/@agentclientprotocol/sdk)
