# AGENTS.md

## Project intent

agentilogue is a minimal agent chat UI that should work with different agent runtimes and providers while remaining easy to understand and run.

The project starts from the assistant-ui minimal template. The existing AI SDK + OpenAI path is a first-class supported integration, not temporary scaffolding.

## Make targets

- `make run` — start the development server on port `8020` by default; use `make run PORT=3000` to override.
- `make stop` — stop the process listening on port `8020` by default; use `make stop PORT=3000` to override.
- `make format` — check formatting.
- `make lint` — run lint checks.
- `make audit` — audit Bun dependencies.
- `make test` — run the unit and integration test suite.
- `make e2e-heym` — run the HeyMCP A2A end-to-end test.
- `make build` — create a production build.
- `make assistant-ui-upstream-check` — check assistant-ui source against upstream.
- `make release BUMP=MAJOR|MINOR|PATCH` — bump the package version, push the commit and tag, and create a GitHub release. Requires a clean working tree.
- `make publish` — publish the package to npm; npm authentication must be configured.

## Working rules

- Keep changes small and understandable.
- Keep the UI intentionally minimal: an excellent conversation surface, composer, and only the agent details users actually need.
- Keep composer guidance opt-in: use tooltips on the relevant controls for hints, limitations, and availability explanations. Never add hint/warning rows below the prompt field; keep the conversation UI clean and free of confusing explanatory text.
- Spell the product name `opencode` in lowercase in UI text, documentation, and comments.
- Do not grow the product for bells and whistles. Every new surface, mode, setting, and abstraction must earn its place.
- Follow KISS and YAGNI. Prefer the smallest design that solves a demonstrated requirement.
- Maximize reuse of existing libraries, especially assistant-ui and the libraries already in the repository. Configure, compose, or adapt before writing replacements.
- Do not reinvent primitives that a maintained dependency already solves well.
- Prefer existing assistant-ui primitives and maintained runtime integrations over custom replacements.
- Do not remove or complicate the working AI SDK path to add agent integrations.
- Add abstractions only when a real second implementation needs them.
- Treat opencode as the first proof, not the only target. Planned agent CLI targets include opencode, pi, codex, claude code, and github copilot; SDK-backed integrations may follow where useful.
- Keep agent/provider domain types independent from assistant-ui and transport-specific types.
- Keep UI concerns in the UI/runtime layer and agent execution concerns behind backend/provider boundaries.
- Prefer standard protocols such as ACP or A2A when they fit, but preserve richer native integrations when they add value.
- Treat MCP/tool integrations separately from agent providers.
- Avoid new infrastructure, state libraries, persistence, auth, or orchestration unless required by the task.
- Do not add an AgentService or AgentRegistry while one configured provider per chat session is enough.
- When provider #2 arrives, prefer a small factory before considering a registry or service.

## Simplicity budget

Treat lines of code as a cost, not a goal.

- Aim to keep agentilogue-specific handwritten source below **5,000 LOC** while the project is young.
- Any change that pushes handwritten source above that budget must explicitly challenge whether the same result can be achieved by deleting code, reusing an existing library, or simplifying the requirement.
- A PR adding more than roughly **300 net LOC** should receive the same challenge even when the repository is below the overall budget.
- Prefer deleting or consolidating code before raising the budget.
- Do not count lockfiles, generated files, documentation, or substantially unmodified upstream/copied assistant-ui or shadcn components against the budget.
- Avoid large files as a smell rather than a rule: when an agentilogue-specific file approaches **400 LOC**, challenge whether it has too many responsibilities before splitting it mechanically.

These are soft limits. Crossing them is allowed when the value is clear, but it should never happen accidentally.

## Current path

```text
assistant-ui -> useChatRuntime -> /api/chat -> AI SDK -> OpenAI
```

Keep this path working.

## Agent integration selection

Every chat lane provides assistant-ui's `AssistantRuntime` to the existing `Thread`. Existing integrations:

- **AI SDK:** `useChatRuntime → /api/chat → AI SDK`.
- **opencode ACP:** `useExternalStoreRuntime → /api/agent → AgentProvider → opencode ACP`.

For a new agent, **evaluate a maintained assistant-ui runtime first**. Use it directly if installed versions, project/session isolation, native controls, lifecycle correctness and capabilities are validated. Otherwise choose an appropriate native SDK/protocol with the smallest necessary server boundary.

`AgentProvider` and `lib/agent/contracts/` are authoritative **for our provider-neutral backend lane**, not universal interfaces that native assistant-ui runtimes must implement. Never create a second projection layer merely to route a maintained runtime through `RunSnapshot` or `AgentRunEvent`. ACP is a useful option for local agent processes, not a compulsory protocol.

See [ADR 0001](docs/decisions/0001-agent-integration-lanes.md) for the accepted selection policy, [CONTRACTS.md](docs/CONTRACTS.md) for the provider-neutral contract, and [ARCHITECTURE.md](docs/ARCHITECTURE.md) for the lane diagram.

## Development approach

1. Keep the UI minimal and the existing AI SDK and ACP paths working.
2. Inspect maintained assistant-ui adapters and the agent's official SDK/protocol before writing glue.
3. Prove project/session ownership, independent permissions/cancellation and honest native outcomes in the actual deployment.
4. Reuse `AgentProvider` only where the backend truly benefits from the existing provider-neutral contract.
5. Preserve native capabilities and document unsupported or untested behavior; add shared APIs only after two real implementations need them.
6. Prefer a small factory for two implementations of the **same backend port**, not a universal runtime registry.

## Lessons Learned

- 2026-12-27: Pitfall: Tests created temp dirs (~125 MB each) without removing them; the full disk surfaced as "flaky" test failures that were chased as timing bugs. Prevention: every test `mkdtemp` needs `after()` cleanup; on unexplained failures run `df -h` before debugging.
- 2026-12-27: Pitfall: E2E asserted on UI text that exists only briefly (auto-collapsing cards) and passed 5/5 by luck. Prevention: assert settled end states, verify a flake fix with 8+ consecutive runs, and never add click retries.
- 2026-12-27: Pitfall: Issue briefs claimed a linked PR was open when it was already merged. Prevention: check `gh pr view <n> --json state` and the code on `main` before planning from an issue brief.
- 2026-12-27: Pitfall: Tests needing a locally installed agent binary passed locally but failed on CI runners without it. Prevention: Gate real-binary tests on a version probe and run `gh pr checks` before reporting green.
- 2026-12-26: Pitfall: Enabling an external-origin UI did not enable a separate same-origin proxy route. Prevention: For origin-support changes, trace and test every browser API path through its own origin guard behind the test proxy.
- 2026-12-26: Pitfall: Empty-state picker gating hid add/manage actions when no targets were configured. Prevention: Keep management available independently of selection availability; verify the fresh-install empty state in a real browser.
- 2026-12-20: Pitfall: A fresh worktree reused stale `node_modules`, so a subagent reported typecheck errors in untouched files. Prevention rule/countermeasure: run `bun install --frozen-lockfile` in every new worktree before validating; re-run failing gates in the coordinator before accepting a subagent's claim.
- 2026-12-11: Pitfall: `next dev` rewrites tracked `AGENTS.md` and a Node-version `pretest` guard blocks `bun run test`. Prevention rule/countermeasure: run `git checkout -- AGENTS.md` after dev-server runs (before adding lessons), and run `bun test ...` directly when the guard fails.
- 2026-11-10: Pitfall: Sampling a child before exec misidentified its environment. Prevention: Verify the executable identity before asserting subprocess isolation.
- 2026-11-09: Pitfall: Bun's preinstall check can run after registry traffic. Prevention: Check runtime versions before invoking the package manager when securing installs.
- 2026-10-24: Pitfall: Isolating only the agent server left ACP children using the app's normal profile. Prevention: Give both app and agent processes disposable HOME/XDG paths in mixed-runtime proofs; never clean user-profile artifacts speculatively.
- 2026-10-24: Pitfall: A timed-out Bun node:test fixture caused cascading registration errors. Prevention: Reproduce the first failing fixture independently and rerun the unchanged suite before treating later errors as separate regressions.
- 2026-10-24: Pitfall: Deferring catalog drift to a follow-up left PR CI red. Prevention: Read the failing job's recovery instructions, apply its prescribed maintenance in the current PR, and verify CI before declaring completion.
- 2026-10-24: Pitfall: A chained worktree-add/merge advanced the coordinator checkout. Prevention: Run each merge in an explicit target workdir and assert the branch before merging; worktree creation never changes the shell's directory.
- 2026-10-24: Pitfall: Denial context and exact prose matching made real-agent E2E brittle. Prevention: Isolate permission scenarios and assert semantic markers and file effects rather than incidental punctuation.
- 2026-10-23: Pitfall: Next's `.next/cache/.tsbuildinfo` retained stale dependency-type errors after an upgrade. Prevention: Invalidate that generated cache and repeat the production build before attributing diagnostics to the current installed packages.
- 2026-10-23: Pitfall: A global agent CLI can differ from the app's pinned SDK/server generation. Prevention: Verify the executable version before E2E and launch a disposable version-matched binary instead of relying on PATH.
- 2026-10-11: Pitfall: Source typechecks missed unsupported exports in Next.js route modules until generated validators existed. Prevention: Keep testable handler factories outside route modules and validate generated route types after browser runs or a production build.

- 2026-10-11: Pitfall: Browser proof imports resolved undeclared dependencies from an ancestor workspace. Prevention: Declare proof dependencies and validate a frozen-lockfile install outside the ancestor dependency tree before trusting build results.

- 2026-10-06: Pitfall: Concurrent Next.js dev servers from one checkout share `.next` state and can reject the second server. Prevention: Run simultaneous app variants from separate worktrees and inspect startup logs before browser testing.
- 2026-10-06: Pitfall: A full filesystem can leave partial checkout writes when `git switch` or `git worktree add` fails. Prevention: Check `df -h` before checkout/worktree operations; after failure, inspect `git status` and verify or restore the tree before continuing.
- 2026-10-07: Pitfall: Unescaped Markdown backticks in a shell-quoted GitHub CLI body triggered command substitution and corrupted the PR text. Prevention: Write multiline PR bodies to a temporary file and pass `--body-file`; verify the published body before proceeding.
- 2026-10-07: Pitfall: Workspace `node_modules` lagged the lockfile, so source inspection used an older assistant-ui release than the reported baseline. Prevention: Install the frozen lockfile in an isolated worktree and verify actual package versions before researching version-specific behavior.
- 2026-10-10: Pitfall: An interrupted delegated spike left task-owned servers running and untracked prototype files. Prevention: Inspect worktree status, exact PIDs, and listening ports immediately after interruption; preserve useful artifacts and stop only task-owned processes before restarting.
- 2026-10-13: Pitfall: Duplicated the repository prefix when forming worktree paths, causing tool calls to be rejected. Prevention: Verify `git rev-parse --show-toplevel` once, then use paths relative to the chosen `workdir`; never concatenate the repository root twice.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
