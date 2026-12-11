# agentilogue

**A minimal chat UI for AI models and agents, with opt-in local runtimes and external agent connections.**

![agentilogue chat showing a multiturn conversation](docs/assets/agentilogue-chat.png)

agentilogue is an open-source chat app built with [Next.js](https://nextjs.org/) and [assistant-ui](https://github.com/assistant-ui/assistant-ui). It keeps the conversation experience focused while allowing different backends.

> **Status:** Early development. AI SDK + OpenAI and opencode ACP are supported. opencode · Native is **Supported for trusted-local use (opt-in)**: one trusted user on one machine, with both app and opencode server bound to loopback and HTTP Basic authentication required on the opencode server. Remote or multi-user hosting is unsupported. The upstream adapter API remains experimental. See [native known issues and recovery](/docs/opencode-native-known-issues.md). Codex ACP is opt-in. AG-UI and A2A connections are implemented but **experimental**, pending backend-specific browser and lifecycle acceptance; only trusted-local loopback HTTP connections are in scope.

## What it does

- Streams model responses through the Vercel AI SDK and OpenAI.
- Offers opt-in Codex ACP text, tools, approvals and Stop using the same conversation surface.
- Offers opt-in local agent sessions through opencode ACP.
- Supports opt-in native opencode conversations for one trusted local user.
- Connects to external AG-UI and A2A agents through maintained assistant-ui adapters, using named endpoint profiles configured in the UI.
- Keeps chat UI separate from backend execution, with session tabs and provider-specific controls.

The primary model-chat path is:

```text
assistant-ui → useChatRuntime → /api/chat → Vercel AI SDK → OpenAI
```

AI SDK transcripts are in-memory and are not persisted. Native opencode session mappings live in the current browser tab's `sessionStorage`; the opencode password stays in memory and must be entered again after reload. External AG-UI and A2A connection metadata is stored in browser local storage when available; bearer tokens and conversation state are memory-only. Chat tabs are not project-isolation or sandbox boundaries.

## Quick start

After the npm package is published, run it with Node.js `>=24.22.1 <25`:

```bash
OPENAI_API_KEY=your-api-key npx agentilogue
```

The server listens on `127.0.0.1:3000`. Pass `--port 3001` to choose another port. Configure optional integrations using environment variables in the shell; the installed application does not load `.env.local` from your current directory.

Requirements: [Node.js](https://nodejs.org/) `>=24.22.1 <25` and [Bun](https://bun.sh/) `>=1.4.4 <2` on `PATH`, plus an [OpenAI API key](https://platform.openai.com/api-keys) for the AI SDK path. CI pins Node.js `24.22.1` and Bun `1.4.4`.

```bash
git clone https://github.com/tbrandenburg/agentilogue.git
cd agentilogue
bun run setup
```

`bun run setup` checks Node.js, the invoking Bun, and Bun on `PATH` before installing from the frozen lockfile. If a check fails, install supported versions, update `PATH`, and retry. Use `bun run setup` rather than a direct `bun install` to run these checks first.

These minimum versions address the eMudhra certificate compromise in the [Node.js security release](https://nodejs.org/en/blog/release/v24.22.1) and [Bun advisory](https://github.com/oven-sh/bun/security/advisories/GHSA-26q8-h657-pf84). The checks verify versions, not effective trust configuration. Assess custom CA stores and external agent binaries separately; update deployment runtimes and images, rebuild embedded runtimes where applicable, and restart affected processes after updates.

For the optional AI SDK + OpenAI path, create `.env.local` in the project root:

```env
OPENAI_API_KEY=your-api-key
```

Start the app and open [http://localhost:3000](http://localhost:3000):

```bash
bun run dev
```

## Optional local opencode integrations

### ACP

Install and authenticate the opencode CLI separately, then add to `.env.local`:

```env
AGENT_API_ENABLED=1
AGENT_TRUSTED_LOCAL=1
OPENCODE_CWD=/absolute/path/to/project
# Optional; defaults to `opencode` on PATH.
# OPENCODE_EXECUTABLE=/absolute/path/to/opencode
```

Restart with `bun run dev`. This API has no caller authentication and must remain bound to loopback on a trusted machine. Do not expose it through a reverse proxy or shared/untrusted network. opencode's tools are not sandboxed by agentilogue. See [API limits and behavior](docs/opencode-agent-api.md).

### Native — Supported for trusted-local use (opt-in)

Use one trusted user's own projects/sessions on one machine, with both app and server bound to loopback, HTTP Basic auth enabled on the opencode server, and the exact configured app origin. The app itself does not implement caller authentication. This is not remote/multi-user support, per-project authorization, or a filesystem sandbox. Tools retain the local user's native opencode permissions and authority.

Use the tested opencode `1.18.35` server generation, not an incompatible global CLI. Start the server from the intended project directory:

```bash
OPENCODE_SERVER_PASSWORD='choose-a-local-password' bunx --package opencode-ai@1.18.35 opencode serve --hostname 127.0.0.1 --cors http://localhost:3000
```

Configure the app server in `.env.local` (do not put the opencode password here), then restart:

```env
OPENCODE_NATIVE_ENABLED=1
OPENCODE_NATIVE_URL=http://127.0.0.1:4096
OPENCODE_NATIVE_APP_ORIGIN=http://localhost:3000
```

Enter the server password in the selected chat when prompted. It is held in that chat's memory only; never put it in app configuration or browser storage. Missing/wrong passwords, invalid server URLs, and app-origin mismatches remain blocked. Loopback/CORS alone are not authentication.

After a server outage, reload the page and re-enter the password to restore the tab-local session mapping/history. Inspect partial work before manually retrying: **Outcome unknown** is not completion, and retrying can repeat side effects. No prompt is automatically resent. Seamless reconnect is not guaranteed, even after a short outage. Native model/agent choices lock after the first message; start a new session to change them.

Read [native known issues, support limits, and recovery](/docs/opencode-native-known-issues.md) before enabling. The pinned `@assistant-ui/react-opencode@0.2.30` API remains **experimental upstream**; retest adapter/SDK/server upgrades, including stream readiness and cancellation. To disable native, unset `OPENCODE_NATIVE_ENABLED` or set it to `0`, then restart the app. Support does not mean default-enabled.

## Optional local Codex ACP

Codex is disabled by default. Install the pinned adapter and Codex runtime separately, then configure the trusted-local server's executable, project directory and API key. No browser login or credential settings are added. See [Codex setup and limits](/docs/codex-acp.md).

## External agent connections (experimental)

Start a compatible AG-UI or A2A backend separately, bound to loopback. No OpenAI API key or additional environment variables are required by agentilogue for these connections; configure model credentials on the backend itself.

1. Open a fresh chat and choose **Agents** beside **Run with**.
2. Select **Add agent**, choose the protocol, enter a name and URL, and select None or Bearer token authentication. Save the profile.
3. Select the named agent under **Run with**. Enter its bearer token when prompted.

| Protocol | Example URL                   | Backend requirement                                                                                                   |
| -------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| AG-UI    | `http://127.0.0.1:8000/agent` | AG-UI HTTP endpoint accepting JSON POST and returning SSE                                                             |
| A2A      | `http://127.0.0.1:9999`       | A2A 1.0 HTTP+JSON or JSON-RPC (non-streaming); origin (card at `/.well-known/agent-card.json`) or full Agent Card URL |

Both use direct browser connections and the official assistant-ui runtimes, not a server proxy. Run the app and backend on loopback; configure the backend to allow only the actual app origin (for example `http://localhost:3000`) and authorize requests. Loopback and CORS are not authentication. Do not expose an unauthenticated privileged backend or use these lanes for remote/shared hosting. Redirects, URL credentials, query strings, and ambient cookies are disallowed. The selected backend receives conversation content and owns model/tool execution.

Saved profiles can be reused across chats, but conversations and credentials are not restored on reload. Close chats using a profile before editing or removing it. Stop or a transport error can leave backend execution **unknown**; check the backend before starting another chat. Real backend interoperability, approvals/interrupts, task continuation and recovery remain subject to separate acceptance.

See [AG-UI setup and limits](docs/ag-ui.md) and [A2A setup and limits](docs/a2a.md).

## Documentation

- [Architecture](docs/ARCHITECTURE.md) — integration lanes and boundaries.
- [Agent contracts](docs/CONTRACTS.md) — provider-neutral backend contract.
- [opencode ACP API](docs/opencode-agent-api.md) — security and API behavior.
- [Codex ACP setup](/docs/codex-acp.md) — pinned executable, server-only authentication and limitations.
- [AG-UI connections](docs/ag-ui.md) — endpoint setup and experimental limits.
- [A2A connections](docs/a2a.md) — Agent Card discovery, supported binding and limits.
- [Development guidance](AGENTS.md) — project principles and workflows.

## Contributing

Before larger changes, read [AGENTS.md](AGENTS.md) and [the architecture guide](docs/ARCHITECTURE.md). Run the project checks with:

```bash
bun run setup
make format
make lint
make test
make build
```

The independent CI `Build` check runs the production Next.js build, including generated route/module validation. Reproduce failures with `bun run setup` and `make build` in a clean checkout; no API keys or agent servers are needed (Google Fonts downloads require network access). Maintainers must make `Build` a required status check for `main` in GitHub rulesets or branch protection; the workflow alone does not enforce merge blocking.

To release, start from a clean working tree and run `make release BUMP=PATCH` (or `MINOR` / `MAJOR`). This bumps the version, pushes the commit and tag to `origin`, and creates a GitHub release. Published stable releases trigger `.github/workflows/publish.yml`, which builds and publishes to npm using trusted publishing. The npm trusted publisher must match owner `tbrandenburg`, repository `agentilogue`, and workflow filename `publish.yml` (without an environment). Run `make publish` for a manual npm publication; npm authentication is required.

The project is early-stage; contributions and feedback are welcome. See [GitHub issues](https://github.com/tbrandenburg/agentilogue/issues).
