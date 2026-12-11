# agentilogue

**One minimal chat interface for AI models and agents.**

![agentilogue chat showing a multiturn conversation](docs/assets/agentilogue-chat.png)

Chat with OpenAI models, work with local coding agents, or connect your own agent backend — all from the same conversation UI. Choose a runtime for each chat and keep the controls you need without turning the interface into an IDE or an agent framework.

Built with [assistant-ui](https://github.com/assistant-ui/assistant-ui) and [Next.js](https://nextjs.org/). Open source under the [MIT license](LICENSE).

[Quick start](#quick-start) · [Integrations](#integrations) · [Architecture](docs/ARCHITECTURE.md) · [Releases](https://github.com/tbrandenburg/agentilogue/releases)

> **Early development · trusted local use only.** The app runs on loopback and has no caller authentication. Do not expose it to other users, a LAN, a reverse proxy or the public internet. Agent integrations are opt-in; AG-UI and A2A are experimental. Read the [security and session boundaries](#security-and-session-boundaries) before enabling agents.

## Quick start

Run the published npm package with [Node.js](https://nodejs.org/) `>=24.22.1 <25` and an [OpenAI API key](https://platform.openai.com/api-keys):

```bash
OPENAI_API_KEY=your-api-key npx agentilogue
```

Open [http://localhost:3000](http://localhost:3000), choose **AI SDK · OpenAI** under **Run with**, and send a message.

The server binds to `127.0.0.1:3000`. Use `npx agentilogue --port 3001` to change the port. The installed app reads environment variables from your shell, not a `.env.local` file in your current directory.

An OpenAI API key is only needed for OpenAI model chat (or as an optional credential for Codex). To use another backend, configure its [integration](#integrations) instead.

### Run from source

Requirements: Node.js `>=24.22.1 <25` and [Bun](https://bun.sh/) `>=1.4.4 <2` on `PATH`. CI pins Node.js `24.22.1` and Bun `1.4.4`.

```bash
git clone https://github.com/tbrandenburg/agentilogue.git
cd agentilogue
bun run setup
```

For OpenAI chat, create `.env.local` in the project root:

```env
OPENAI_API_KEY=your-api-key
```

Start the app:

```bash
bun run dev
```

Open [http://localhost:3000](http://localhost:3000). Use `bun run setup` rather than a direct `bun install`: it validates Node.js, the invoking Bun, and Bun on `PATH` before installing from the frozen lockfile. If a check fails, update your runtimes and `PATH`, then retry.

## What it does

- **Focused conversations.** Streaming responses, Markdown, model selection and multiple chat tabs in one minimal interface.
- **Local coding agents.** Use opencode or Codex via ACP for text, native tool activity, approvals and Stop. The native opencode adapter also exposes its own model and agent choices.
- **Bring your own agent.** Connect named AG-UI or A2A endpoints using the maintained assistant-ui adapters. These integrations are experimental.
- **Backend-specific behavior.** One runtime per chat; agentilogue presents native capabilities rather than forcing every backend into the same execution model.

## Integrations

Choose a backend in a fresh chat using **Run with**. Capabilities and lifecycle guarantees differ by integration.

| Integration       | Status                                  | What you can use                                                                                       | Setup                                                           |
| ----------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| AI SDK · OpenAI   | Supported                               | Streaming model chat                                                                                   | [Quick start](#quick-start)                                     |
| opencode ACP      | Supported, opt-in                       | Local coding agent, tools, approvals, Stop                                                             | [ACP](#acp)                                                     |
| opencode · Native | Supported for trusted-local use, opt-in | Native sessions, model/agent selection, tools, approvals and history recovery within documented limits | [Native setup](#native--supported-for-trusted-local-use-opt-in) |
| Codex ACP         | Opt-in                                  | Local coding agent, tools, approvals, Stop                                                             | [Codex setup](docs/codex-acp.md)                                |
| AG-UI             | Experimental                            | Direct browser connection to an AG-UI HTTP/SSE agent                                                   | [AG-UI guide](docs/ag-ui.md)                                    |
| A2A               | Experimental                            | Direct browser connection to A2A 1.0 agents                                                            | [A2A guide](docs/a2a.md)                                        |

Native opencode's upstream adapter API remains experimental. External AG-UI and A2A integrations are implemented but await backend-specific browser and lifecycle acceptance. Pi, Claude Code and GitHub Copilot are potential future integrations, not available runtimes.

## Optional local opencode integrations

For a source checkout, put the following server settings in `.env.local` and restart the app. For the npm package, export the settings in your shell before starting it.

### ACP

Install and authenticate the opencode CLI separately, then configure:

```env
AGENT_API_ENABLED=1
AGENT_TRUSTED_LOCAL=1
OPENCODE_CWD=/absolute/path/to/project
# Optional; defaults to opencode on PATH.
# OPENCODE_EXECUTABLE=/absolute/path/to/opencode
```

Restart and select **opencode** under **Run with**. The app-owned API is unauthenticated and must remain loopback-only. Agent tools are not sandboxed by agentilogue. See [opencode ACP API behavior and limits](docs/opencode-agent-api.md).

### Native — Supported for trusted-local use (opt-in)

Use one trusted user's own projects and sessions on one machine. Both servers must bind to loopback; the opencode server requires HTTP Basic authentication and the exact configured app origin.

Start the tested opencode server generation from the intended project directory (requires Bun):

```bash
OPENCODE_SERVER_PASSWORD='choose-a-local-password' bunx --package opencode-ai@1.18.35 opencode serve --hostname 127.0.0.1 --cors http://localhost:3000
```

Configure the app server and restart:

```env
OPENCODE_NATIVE_ENABLED=1
OPENCODE_NATIVE_URL=http://127.0.0.1:4096
OPENCODE_NATIVE_APP_ORIGIN=http://localhost:3000
```

Select **opencode · Native** and enter the server password in the chat when prompted. Never put that password in app configuration or browser storage. Adjust the configured origin and server CORS together if you change the app port.

Native model and agent choices lock after the first message; start a new session to change them. After an outage, reload and re-enter the password if recovery fails. Inspect partial work before retrying; no prompt is automatically resent.

Read [native support limits, tested versions and recovery](docs/opencode-native-known-issues.md) before enabling. The tested adapter is `@assistant-ui/react-opencode@0.2.30` with SDK/server `1.18.35`. Do not substitute an incompatible global CLI; retest upgrades. To disable, unset `OPENCODE_NATIVE_ENABLED` or set it to `0` and restart.

## Optional local Codex ACP

Codex is disabled by default. Install the pinned adapter and runtime separately; configure the server-owned executable, project directory and API key. The integration does not add browser login or credential settings.

Follow the [Codex ACP setup and limits](docs/codex-acp.md) before enabling it. Codex's own sandbox and permission policy govern its tools.

## External agent connections (experimental)

Start a compatible backend separately on loopback. Agentilogue does not need an OpenAI API key or extra environment variables for these connections; configure model credentials on the backend itself.

1. In a fresh chat, choose **Agents** beside **Run with**.
2. Select **Add agent**, pick the protocol, enter a name and URL, then choose None or Bearer token authentication and save.
3. Select the named agent under **Run with** and enter the bearer token if prompted.

| Protocol | Example URL                   | Backend requirement                                                                                  |
| -------- | ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| AG-UI    | `http://127.0.0.1:8000/agent` | JSON POST with SSE responses                                                                         |
| A2A      | `http://127.0.0.1:9999`       | A2A 1.0 HTTP+JSON (streaming REST) or JSON-RPC (non-streaming); server origin or full Agent Card URL |

Connections go directly from the browser to the backend, without a server proxy. Configure the backend to allow only the actual app origin and authorize requests. Redirects, URL credentials, query strings and ambient cookies are disallowed. Close chats using a profile before editing or removing it.

See the [AG-UI guide](docs/ag-ui.md) and [A2A guide](docs/a2a.md) for supported behaviors and experimental limits.

## Security and session boundaries

- **Local is not a sandbox.** Chat tabs are not project-isolation or authorization boundaries. Agent tools retain their native permissions. Loopback and CORS are not caller authentication.
- **Know where data goes.** The selected backend receives conversation content and owns model/tool execution for agent integrations. AI SDK chat sends requests to OpenAI; a local UI does not make model inference local.
- **Know what survives reload.** AI SDK transcripts are in memory. ACP runs and observation state are not durable. Native opencode mappings use tab-local `sessionStorage`; its password stays in memory. External connection profiles use local storage when available; tokens and conversations are memory-only.
- **Stop is not always completion.** After a disconnect, interruption or transport error, an agent outcome may be unknown. Inspect backend state and partial work before retrying; repeated prompts can repeat side effects. Seamless reconnect is not guaranteed.

See the integration-specific guides for authorization, cancellation, recovery and unsupported behaviors. Remote/shared hosting and multi-user use are unsupported.

## Architecture

agentilogue keeps one assistant-ui conversation surface and chooses a runtime per chat. Maintained adapters are used directly where they fit; ACP integrations use an app-owned backend for native run admission, observation and controls.

```text
assistant-ui Thread
  ├─ AI SDK         → /api/chat → OpenAI
  ├─ ACP            → app API → opencode / Codex
  ├─ opencode Native → authenticated local server
  ├─ AG-UI          → configured agent endpoint
  └─ A2A            → configured agent endpoint
```

These are alternative integration paths, not layers of a universal agent framework. The goal is to reuse upstream capabilities, preserve native behavior and keep app-owned code small.

## Documentation

| Guide                                                                  | Purpose                                           |
| ---------------------------------------------------------------------- | ------------------------------------------------- |
| [Architecture](docs/ARCHITECTURE.md)                                   | Runtime lanes, boundaries and design intent       |
| [Agent contracts](docs/CONTRACTS.md)                                   | App-owned backend lifecycle and provider contract |
| [Integration decision](docs/decisions/0001-agent-integration-lanes.md) | How new runtime integrations are selected         |
| [opencode ACP](docs/opencode-agent-api.md)                             | API behavior and security                         |
| [opencode Native](docs/opencode-native-known-issues.md)                | Support scope, compatibility and recovery         |
| [Codex ACP](docs/codex-acp.md)                                         | Setup, credentials and limits                     |
| [AG-UI](docs/ag-ui.md) · [A2A](docs/a2a.md)                            | External connection guides                        |
| [Development guidance](AGENTS.md)                                      | Project principles and workflows                  |

## Contributing

Issues, feedback and focused contributions are welcome. Read [AGENTS.md](AGENTS.md) and the [architecture guide](docs/ARCHITECTURE.md) before making larger changes. Open an [issue](https://github.com/tbrandenburg/agentilogue/issues) to discuss a new integration or report a problem.

Run the project checks in a clean checkout:

```bash
bun run setup
make format
make lint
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
