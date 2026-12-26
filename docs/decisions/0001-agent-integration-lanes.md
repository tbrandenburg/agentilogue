# ADR 0001: Choose agent integrations at the boundary that fits

**Status:** Accepted; native OpenCode lane retired by #119
**Date:** 2026-10-10
**Related:** [Issue #29](https://github.com/tbrandenburg/agentilogue/issues/29), [Issue #33](https://github.com/tbrandenburg/agentilogue/issues/33), [Issue #34](https://github.com/tbrandenburg/agentilogue/issues/34), [opencode comparison spike](../spikes/2026-10-opencode-integration-comparison.md), [trusted-local boundary and E2E report](../spikes/2026-10-opencode-local-boundary-issue-34.md)

> **Retirement note (2026-12-26):** The native OpenCode integration and its trusted-local support were retired by [#119](https://github.com/tbrandenburg/agentilogue/issues/119), following the maintainer decision in [#118](https://github.com/tbrandenburg/agentilogue/issues/118). The native-lane policy, trust-boundary, options, consequences, prerequisites, and addendum below are historical and superseded; they are not current implementation, setup, or support guidance. OpenCode remains available through ACP.

## Original context (historical)

Agentilogue has an established opencode ACP implementation and a first-class AI SDK `/api/chat` lane. Assistant-ui also publishes an experimental `useOpenCodeRuntime` adapter. The comparison and follow-up probe found that direct server access can expose sessions and project files across directories in the tested configuration. That evidence remains valid: profile separation is not a security sandbox, and the probe remains **NO-GO for project isolation**. The maintainer's revised decision scopes the proposed native lane to one trusted local user; cross-project access by that same user is within this product trust boundary, rather than a required authorization guarantee. See the linked report and [#33](https://github.com/tbrandenburg/agentilogue/issues/33) for exact evidence, tests, and limits.

The app needs a maintainable path to multiple agents without making ACP mandatory, copying adapter implementations, or reducing native agent behavior to a premature lowest-common-denominator interface.

## Original decision (historical; native lane superseded by #119)

1. **Use assistant-ui `AssistantRuntime` as the common frontend contract.** AGENTILOGUE's `Thread` consumes an `AssistantRuntime` supplied by `AssistantRuntimeProvider`. Each integration may supply it through a maintained assistant-ui hook or a custom runtime adapter. This does **not** prescribe an identical backend.
2. **Keep ACP as the current opencode lane.** Its server-owned project, conversation/session binding, native run lifecycle and independent permission/cancel controls fit the current trusted-local architecture. This is a current implementation choice, **not** an ACP-first rule.
3. **Evaluate a maintained assistant-ui adapter first** for each new integration. Adopt it only after verifying installed-package compatibility, a concrete browser-to-local-server access boundary appropriate to the deployment, conversation/tab isolation, truthful completion/cancellation, live permission handling, reconnect/reattach claims, and preservation of important native capabilities. Use its public runtime and existing `Thread` instead of duplicating projection logic.
4. **Choose protocols at the boundary they actually serve.** ACP is an option for local native-agent processes; AG-UI is an agent-to-UI event/interaction protocol; A2A is for remote agent task/artifact interactions. None is a mandatory intermediate layer.
5. **Use a native SDK/API with minimal server glue when justified** by a missing maintained adapter, security/deployment ownership, or a tested native capability. Keep provider-specific semantics at that adapter boundary.
6. **Keep `AgentProvider` optional and scoped.** `AgentProvider`, `RunObservation`, `RunSnapshot`, `AgentRunEvent`, and `/api/agent` are authoritative **for the app-owned provider-neutral backend lane**. A framework-native integration need not implement, translate through, or duplicate them. Shared security and lifecycle _behaviors_ must still be demonstrated in each lane.

Agent-specific behavior remains agent-specific: project/workspace selection, process lifecycle, session identity and history, model/agent selection semantics, native permissions and questions, cancellation evidence, tool parts, and child-agent transcript shape. Normalize only behaviors required at an actual shared boundary; do not force every integration through `AgentProvider`.

**Historical trust boundary:** The retired native opencode lane was scoped to one trusted local user. That user's configured projects and sessions were within the same trust scope; the app did not promise per-project authorization or isolation. The #33 evidence remains a NO-GO for project isolation and documents why separate profiles are not security sandboxes. This retired scope is not a current product guarantee.

**Historical experimental implementation:** PR #36 provided the off-by-default trusted-local opt-in described in the boundary report. The requirements below were considered for production approval; this implementation and approval path were retired by #119.

Before the retired lane's proposed enablement, implementation was required to demonstrate a concrete browser-to-local-server access boundary. Loopback binding is not authorization; allowed-origin/CORS behavior and server authentication were to be verified in the actual deployment. Never embed an app-owned privileged secret in frontend code or expose the server to unrestricted external clients. This checklist is historical, not an active enablement path.

**Original scope of acceptance:** This ADR approved the integration-selection policy and retention of the ACP opencode lane, and at that time considered a one-user trusted-local native scope. Issue #119 supersedes that native scope; the integration-selection policy and ACP lane remain.

## Original options considered (historical)

- **Keep ACP for opencode:** selected for the current product lane; preserves the server-owned project/session boundary and has live lifecycle evidence.
- **Add assistant-ui native opencode runtime:** selected in the original decision for an off-by-default experiment. This lane was later retired by #119.
- **Support both opencode lanes:** the original decision retained ACP alongside the experimental native lane. Only ACP remains supported after #119.
- **Build a custom runtime or universal service/registry:** rejected; duplicates maintained assistant-ui behavior or adds abstractions without a second provider selection requirement.

## Consequences of the original decision (historical where native)

- The existing ACP and AI SDK `/api/chat` paths remain unchanged.
- ACP remains the current OpenCode integration; this does not make ACP mandatory for every future agent.
- Future adapter work must record actual package/peer versions, project/session ownership, native cancellation/permission semantics, and evidence for each advertised capability.
- The retired native implementation's adapter compatibility, approval behavior, recovery limits, and historical evidence are recorded in the linked reports; none describe a current native integration.
- `lib/agent/contracts/` remains authoritative for the provider-neutral lane; the shared frontend uses assistant-ui's upstream `AssistantRuntime` contract. No second contract or cross-adapter translation requirement is created.

## Historical prerequisites considered before native-lane retirement

- These prerequisites applied to the retired native lane and do not constitute a current production-approval path.
- Verify the concrete browser-to-local-server access boundary against unauthorized website origins and remote clients: configured allowed-origin/CORS behavior, server authentication behavior, loopback binding, and no app-owned privileged secret in frontend assets or requests. Loopback and CORS alone are not authorization; do not enable unrestricted external exposure.
- Pin and test the installed upstream adapter, SDK, and opencode server versions. Confirm create, continuation, and automatic-title behavior; the comparison observed a title-generation HTTP 400.
- Verify permissions, cancellation outcomes/races, independent per-tab and multi-tab/multi-session behavior, and disconnection/reload/process-loss behavior before claiming those capabilities.
- Keep the upstream assistant-ui adapter as the runtime and existing per-tab runtime structure. Do not add a project-isolation proxy/profile requirement solely to separate projects belonging to the same trusted local user.

The original native integration followed the upstream [assistant-ui opencode quickstart](https://www.assistant-ui.com/docs/runtimes/opencode/quickstart) for its session/thread runtime and custom client configuration. That adapter was removed with #119; this link is retained as historical rationale, not setup guidance.

## Historical reconsideration criteria (not a current roadmap)

- The app's trust model changes beyond one trusted local user; that would require a new explicit authorization decision and evidence, not an assumption that profiles are sandboxes.
- A stable/pinned assistant-ui package version supports this app's dependencies, browser/server access controls are confirmed for the deployment, and native create/continuation/title actions pass against the matching opencode server version.
- A second concrete provider creates a real selection need; then evaluate a small factory rather than preemptively adding a registry.

## 2026-10-24 addendum (historical; native lane retired by #119)

At the time, the original 2026-10-10 decision and experimental milestone were followed by trusted-local support claims. The native lane was subsequently retired by #119; those claims and their verification below are historical and are not current support promises. Historical issues [#34](https://github.com/tbrandenburg/agentilogue/issues/34), [#37](https://github.com/tbrandenburg/agentilogue/issues/37), and [#38](https://github.com/tbrandenburg/agentilogue/issues/38) remain useful evidence, but closure does not turn failures into passes.

Fresh production-build browser checks with adapter `0.2.30` and SDK/server `1.18.35` verified native multi-turn/tools, real approved/denied file effects, Stop with a captured late callback blocked by the mounted client, independent tabs/model/agent choices, official runtime/server title agreement, and reload/password/history restoration without replay or password storage. AI SDK/ACP smoke and a 390px native layout passed. The upstream adapter API remains **experimental** and upgrades need compatibility retesting.

The coordinator originally reproduced a second-tab reload fallback failure in [#65](https://github.com/tbrandenburg/agentilogue/issues/65). RCA identified the eager-adapter/lazy-SDK subscription mismatch; the first-event/error bridge and explicit signal lifecycle corrected false reconnects without changing auth deadlines. Repeated production checks then restored both tabs after 2s/16s outages, retaining history/unknown outcomes and five explicit prompts without resend. The earlier failures remain valid historical evidence. Supported fallback is full-page reload → password re-entry → inspect partial work; no seamless reconnect guarantee is added. The guard protects this client's permission requests, not direct callers after server abort. No remote/multi-user hosting, project ACL, filesystem sandbox, durable account history, automatic resume/resend, or server-wide permission revocation is promised. Separate remote-host testing remains **NOT TESTED and unsupported**. See the retained [#34 boundary report](../spikes/2026-10-opencode-local-boundary-issue-34.md) and [#37 recovery investigation](../spikes/issue-37-native-recovery.md); all are historical following retirement.
