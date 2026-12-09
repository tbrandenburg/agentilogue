# External A2A agents (experimental)

Add an A2A profile from the same **Agents** dialog as AG-UI and enter the loopback HTTP server origin (for example http://127.0.0.1:9999). Select the named connection in Run with. Enter a bearer token when required.

Browsers send an `Origin` header, so the backend must explicitly allow the app origin. For example, `opencode-a2a-lite` rejects browser requests with 403 unless started with `--cors-origin <app origin>`; without it the dialog reports the Agent Card as unavailable.

The official A2AClient discovers the Agent Card at /.well-known/agent-card.json. The initial lane requires an advertised A2A 1.0 HTTP+JSON binding on the exact configured origin, with no tenant or required extensions and no unsupported required authentication. Other advertised addresses are not followed. Redirects and ambient cookies are disabled; the backend must authorize requests and restrict CORS. No server proxy, credentials on disk, or synthetic prompt. The selected origin is trusted with conversation content.

The official useA2ARuntime handles messages, task state and artifacts. Agents that answer only through streamed `text/plain` artifacts (such as `opencode-a2a-lite`, verified with 0.12.2) have that text rendered as the assistant message; other artifact types are counted but not displayed. Each conversation has a separate client/runtime. The app does not restore task/context IDs on reload. Stop invokes the maintained client cancellation path, but local abort alone is not confirmation; after Stop or error the tab disables new sends and reports unknown outcome. Verify the backend before starting a new conversation. Task recovery, advanced auth, other bindings, non-text artifacts, and input-required continuation need backend-specific acceptance before being advertised as supported.

See [AG-UI](ag-ui.md) for shared connection behavior and #81/#82 for acceptance criteria.
