# agentilogue

**One minimal chat interface for AI models and agents.**

![agentilogue chat showing a multiturn conversation](docs/assets/agentilogue-chat.png)

Chat with OpenAI models, local coding agents or your own agent backend. Pick a runtime per chat, with provider controls where supported. No IDE, orchestration engine or agent framework.

Built with [assistant-ui](https://github.com/assistant-ui/assistant-ui) and [Next.js](https://nextjs.org/). [MIT licensed](LICENSE).

[Quick start](#quick-start) · [Integrations](#integrations) · [Architecture](docs/ARCHITECTURE.md) · [Releases](https://github.com/tbrandenburg/agentilogue/releases)

> **Early development · trusted local use only.** The app runs on loopback and has no caller authentication. Do not expose it to other users, a LAN, a reverse proxy or the public internet. Agent integrations are opt-in; AG-UI and A2A are experimental. Read the [security and session boundaries](#security-and-session-boundaries) before enabling agents.

## Quick start

Run the published npm package with [Node.js](https://nodejs.org/) `>=24.22.1` and an [OpenAI API key](https://platform.openai.com/api-keys):

```bash
OPENAI_API_KEY=your-api-key npx agentilogue
```

Open [http://localhost:3000](http://localhost:3000), choose **AI SDK · OpenAI** under **Run with**, and send a message.

The server binds to `127.0.0.1:3000`. Use `npx agentilogue --port 3001` to change the port. The installed app reads environment variables from your shell, not a `.env.local` file in your current directory.

Using another backend? Follow its [setup guide](#integrations); OpenAI credentials are not required unless that backend uses them.

### Run from source

Requirements: Node.js `>=24.22.1` and [Bun](https://bun.sh/) `>=1.4.4` on `PATH`. CI pins Node.js `24.22.1` and Bun `1.4.4`.

```bash
git clone https://github.com/tbrandenburg/agentilogue.git
cd agentilogue
bun run setup
```

For OpenAI chat, create `.env.local` in the project root:

```env
OPENAI_API_KEY=your-api-key
# Optional remote dev origins; hostname patterns only, without scheme or port.
# Uncomment and adjust if using a tunnel or preview domain:
# AGENTILOGUE_ALLOWED_DEV_ORIGINS=**.ngrok-free.dev,**.ngrok.io,**.ngrok.app,**.org
```

The optional `AGENTILOGUE_ALLOWED_DEV_ORIGINS` setting only affects the development server. Leave it unset for the default local origins; restart the server after changing it.

Start the app:

```bash
bun run dev
```

Open [http://localhost:3000](http://localhost:3000). Use `bun run setup`, not direct `bun install`: it checks Node.js and both the invoking and on-PATH Bun before frozen-lockfile installation. Fix runtime versions and `PATH` if checks fail.

## What it does

- **Model chat:** streaming responses, Markdown and model selection.
- **Agent chat:** native tool activity, approvals and Stop on supported agent runtimes.
- **Separate conversations:** multiple chat tabs, each with its own runtime and provider-specific controls.

## Integrations

Choose a backend in a fresh chat using **Run with**. Capabilities and lifecycle guarantees differ by integration.

| Integration     | Status             | Setup                            |
| --------------- | ------------------ | -------------------------------- |
| AI SDK · OpenAI | Supported          | [Quick start](#quick-start)      |
| opencode (ACP)  | Supported · opt-in | [ACP](#acp)                      |
| Codex ACP       | Opt-in             | [Codex guide](docs/codex-acp.md) |
| AG-UI           | Experimental       | [AG-UI guide](docs/ag-ui.md)     |
| A2A             | Experimental       | [A2A guide](docs/a2a.md)         |

AG-UI and A2A await backend-specific browser and lifecycle acceptance. External-agent management is available on localhost and non-loopback HTTPS app origins; connection profiles are stored separately per browser origin. Pi, Claude Code and GitHub Copilot are not yet available.

## Optional local opencode integrations

Set server variables in the checkout's `.env.local` or export them in your shell for the npm package. Restart after changes.

### ACP

Install and authenticate the opencode CLI separately, then configure:

```env
OPENCODE_ACP_ENABLED=1
AGENT_TRUSTED_LOCAL=1
OPENCODE_ACP_CWD=/absolute/path/to/project
# Optional; defaults to opencode on PATH.
# OPENCODE_ACP_EXECUTABLE=/absolute/path/to/opencode
```

Select **opencode (ACP)** under **Run with** after restarting. Read the [ACP API behavior and security limits](docs/opencode-agent-api.md) before enabling.

## Optional local Codex ACP

Follow the [Codex ACP setup and limits](docs/codex-acp.md) to install pinned runtimes and configure server-side credentials, executable and project directory. Codex is disabled by default; its native sandbox and permissions govern tools.

## Codex Native — Preview

For trusted-local experimentation, register MCP servers in your ordinary Codex configuration and launch:

```bash
make run-native
```

Open [the normal chat](http://127.0.0.1:8020) and select **Codex Native · Preview** in **Run with** (or set `PORT` to an unused port). The older preview page remains available for diagnostics. Stop an existing development server first. Ordinary `make run` does not expose the preview.

The launcher listens on loopback only and selects your existing `CODEX_HOME` (default `~/.codex`). Codex uses its own authentication, configuration and MCP connections. Agentilogue does not copy credentials, modify the profile, or manage MCP registration. Codex may update its own profile during use. To select a different already-authenticated profile, run `CODEX_HOME=/absolute/path/to/profile make run-native`.

For example, add a trusted local server to the selected profile's standard `config.toml`:

```toml
[mcp_servers.example]
command = "node"
args = ["/absolute/path/to/your-mcp-server.js"]
```

**Experimental, not a supported lane.** Launching this preview opts into real turns using the selected profile's native permissions. Use only trusted MCP servers and synthetic/public data; guest network isolation is not verified. Do not expose it to untrusted or shared users. The fixture route is unavailable with an existing profile.

For a **single-user authenticated HTTPS reverse proxy only**, the operator may explicitly set
`AGENTILOGUE_SPIKE_CODEX_TRUSTED_PROXY=1` alongside the existing
`AGENT_TRUSTED_LOCAL=1` and exact `AGENT_TRUSTED_APP_ORIGIN=https://chat.example.org`.
The proxy must enforce authentication for the sole operator, overwrite forwarded host/protocol headers,
and block direct backend access as described in the [agent HTTP boundary](docs/opencode-agent-api.md).
This assertion does not implement authentication or guest network isolation. Remote access is off by default.

For credential-free diagnostics, run `AGENTILOGUE_SPIKE_CODEX_REAL_TURN=0 make run-native` and open `/spikes/codex-mcp-apps`. Existing caller-prepared test directories (`AGENTILOGUE_SPIKE_CODEX_DIR`) retain the prior isolated test behavior. See [ADR 0003](docs/decisions/0003-codex-native-mcp-apps-boundary.md). The normal chat preview is opt-in. Within one tab it continues the same Codex thread: one `thread/start`, then one `turn/start` per accepted prompt, sequentially (the composer is disabled while a turn runs, after an unknown outcome, on error and on expiry; sessions still expire after 15 minutes and nothing is persisted or recoverable after a reload). A conversation supports one registration: the first delivered (server, resource) pair owns it and repeated instances of that same pair are fine; any other pair, including another resource on the same server, renders as a plain note and gets no reads. Recorded GAP: the stock renderer sends only `serverId`, so `tools/call` is bound to that registration's server, not to one widget, and every call still needs explicit Allow. Limits: a 5-minute absolute deadline per turn (the fixed 15-minute session expiry still applies), 8 turns per conversation (then the composer stays off and the thread says so), 16 retained items per turn, 1 MiB per final item and 1 MiB in total for live deltas (overflow ends the turn as unknown and interrupts it once), 32 app tool calls per session. An unbound elicitation (Codex 0.180.0 makes `turnId` nullable) is declined, a child disconnect or an MCP call that never completed blocks further turns, and app-call approvals are shown as session-level, never attributed to the latest turn. While a turn runs, the preview shows Codex's native agent-message text deltas and the latest MCP tool progress in the current assistant message (same 500 ms poll, no streaming transport); the authoritative completed text replaces it once. This is live feedback only: generated HTML is never streamed or mounted before the validated final result, and a native model may emit nothing visible while it generates (the existing running state is then all you see). Deltas arriving before `turn/start` answers are not replayed. This is bounded preview work: it does not satisfy the supported multi-turn lane acceptance (real installed MCP App, real approvals and generated-HTML isolation remain unverified).

## External agent connections (experimental)

Start a compatible backend on loopback or use a remote HTTPS one. Configure model credentials there; no extra app environment variables are needed.

1. In a fresh chat, choose **Agents** beside **Run with**.
2. Select **Add agent**, pick the protocol, enter a name and URL, then choose None or Bearer token authentication and save.
3. Select the named agent under **Run with** and enter the bearer token if prompted.

- **AG-UI:** `http://127.0.0.1:8000/agent` — JSON POST with SSE responses.
- **A2A:** `http://127.0.0.1:9999` or a full Agent Card URL — A2A 1.0 HTTP+JSON (streaming REST) or JSON-RPC (streaming when the card advertises it).

Loopback backends are called directly from the browser (allow the app origin via CORS and authorize requests). Remote HTTPS backends are reached through a same-origin proxy in the app that blocks private/loopback/metadata targets, does not follow redirects and forwards only the bearer token and protocol headers; remote hosts see your conversation content. URL credentials, query strings and ambient cookies are disallowed. External-agent media URLs never load automatically; opening a link is an explicit browser action. Remote proxy requests are limited to 1 MiB uploads, 16 MiB responses, 8 simultaneous requests, 60 seconds of idle time and a 15-minute total upstream deadline. Close chats using a profile before editing or removing it.

See the [AG-UI guide](docs/ag-ui.md) and [A2A guide](docs/a2a.md) for supported behaviors and experimental limits.

## Security and session boundaries

- **Local is not a sandbox.** Chat tabs are not project-isolation or authorization boundaries. Agent tools retain their native permissions. Loopback and CORS are not caller authentication.
- **Know where data goes.** The selected backend receives conversation content and owns model/tool execution for agent integrations. AI SDK chat sends requests to OpenAI; a local UI does not make model inference local.
- **Know what survives reload.** AI SDK transcripts are in memory. ACP runs and observation state are not durable. External connection profiles use local storage when available; tokens and conversations are memory-only. Old native opencode tab mappings are ignored and never resumed; browser storage cleanup is best-effort, so those conversations cannot be recovered.
- **Stop is not always completion.** After a disconnect, interruption or transport error, an agent outcome may be unknown. Inspect backend state and partial work before retrying; repeated prompts can repeat side effects. Seamless reconnect is not guaranteed.

See each integration guide for its authorization, cancellation and recovery limits.

The flag-gated Codex Native preview is not a supported lane; its bounded experimental security boundary is recorded in [ADR 0003](docs/decisions/0003-codex-native-mcp-apps-boundary.md).

## Architecture

One assistant-ui conversation surface, separate runtimes. ACP uses an app-owned backend; other agent integrations use maintained adapters directly.

```text
assistant-ui Thread
  ├─ AI SDK          → /api/chat → OpenAI
  ├─ ACP             → app API → opencode / Codex
  ├─ AG-UI           → configured agent endpoint
  └─ A2A             → configured agent endpoint
```

These are alternative paths, not layers of a universal agent framework. Reuse upstream capabilities and keep app-owned code small.

## Documentation

- [Architecture](docs/ARCHITECTURE.md) — runtime lanes and boundaries.
- [Agent contracts](docs/CONTRACTS.md) — app-owned provider and lifecycle contract.
- [Integration decision](docs/decisions/0001-agent-integration-lanes.md) — how we select new runtimes.
- [Development guidance](AGENTS.md) — project principles and workflows.

## Contributing

Feedback and focused contributions are welcome. Read [AGENTS.md](AGENTS.md) before larger changes, or [open an issue](https://github.com/tbrandenburg/agentilogue/issues) to discuss an integration or report a problem.

Run the project checks in a clean checkout:

```bash
bun run setup
make format
make lint
make audit
make test
bun run typecheck
make build
```

The production build validates generated Next.js route/module types. No API keys or agent servers are needed for the build; Google Fonts downloads require network access.

<details>
<summary>Runtime security and release maintenance</summary>

The minimum runtime versions address the eMudhra certificate compromise in the [Node.js security release](https://nodejs.org/en/blog/release/v24.22.1) and [Bun advisory](https://github.com/oven-sh/bun/security/advisories/GHSA-26q8-h657-pf84). Version checks do not verify effective trust configuration. Assess custom CA stores and external agent binaries separately; update deployment runtimes and images, rebuild embedded runtimes where applicable, and restart affected processes after updates.

Maintainers must make the independent CI `Build` check required for `main` in GitHub rulesets or branch protection; the workflow alone does not enforce merge blocking.

From a clean working tree, run `make release BUMP=PATCH` (or `MINOR` / `MAJOR`) to bump the version, push the commit and tag to origin, and create a GitHub release. Stable published releases trigger [publish.yml](.github/workflows/publish.yml), which builds and publishes to npm using trusted publishing. The npm trusted publisher must match owner `tbrandenburg`, repository `agentilogue`, and workflow filename `publish.yml` (without an environment). Use `make publish` for manual publication with npm authentication.

</details>

## License

[MIT](LICENSE).
