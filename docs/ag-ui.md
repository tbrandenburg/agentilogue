# External AG-UI agents (experimental)

In a fresh chat, choose **Agents** beside Run with, add a named AG-UI connection, then select it under Run with. Enter a bearer token in the chat if the backend requires one. The browser connects directly using the maintained HttpAgent and useAgUiRuntime; no environment variables or server proxy are required.

The initial boundary is loopback HTTP for both app and backend. Configure the backend to allow only the actual app origin, authorize each request, and accept AG-UI JSON POST with SSE responses. No redirects, URL credentials, query strings, cookies or remote hosts are permitted by the client configuration. No connection is probed with a prompt. Local browser access is not authorization; do not expose an unauthenticated privileged backend. Treat the endpoint as trusted with all conversation content.

Connection metadata is stored in browser local storage when available. Tokens and conversations are memory-only; reload does not resume a conversation. A selected connection cannot be edited or removed while any open tab references it. Close those tabs first. The backend owns model and tool execution. Stop aborts the HTTP transport, not proof of backend cancellation. After error or Stop the tab reports an unknown backend outcome and disables new sends; verify the backend before starting a new chat. Do not rely on arbitrary interrupts, durable resume, approvals, attachments or generative UI without separate backend-specific acceptance.

The app uses the stock Thread and existing ComposerExtra slot. [A2A connections](a2a.md) reuse the same connection type and dialog with their own maintained client and runtime. See issues #81 and #82 for acceptance criteria.
