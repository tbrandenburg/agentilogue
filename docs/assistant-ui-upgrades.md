# assistant-ui upgrade baseline

> **Retirement note (2026-12-26):** Historical native OpenCode adapter and SDK upgrade evidence below describes a retired integration ([#119](https://github.com/tbrandenburg/agentilogue/issues/119)); those packages are no longer dependencies and are not setup guidance.

Copied-source drift is checked offline by `bun run assistant-ui:drift-check`.
The machine-readable baseline in [assistant-ui-source.json](assistant-ui-source.json)
tracks 21 verified copied registry components and support helpers, including `attachment.aui.tsx`,
`tool-fallback.aui.tsx`, and `model-selector.tsx`. The two session-control
components are app-owned. Do not infer ownership from filenames or `.aui` suffixes:
inventory each local element against the pinned registry source.

The check formats temporary copies with the repository's installed Oxfmt version
and compares SHA-256 digests. It verifies local files against a reviewed digest
and reports the pinned source path/blob; it does **not** fetch or independently
compare upstream source in CI. It does not rewrite source files or access GitHub.
Verify exact upstream blobs when explicitly refreshing the baseline, as described
in the release procedure below.

The copied baseline was refreshed from `assistant-ui/assistant-ui` at
`@assistant-ui/react@0.15.40` (tag commit `49576871e4c83e55296ea9513da8532d8b50f76b`).
The latest-release comparison subsequently identified changes in Thread and
ToolFallback; those two files now track the `@assistant-ui/react@0.16.0` release
at commit `de4584cd326dca5c022242d576d6ef37cf5aafa9`. The app-owned
`AssistantText`, `AssistantImage`, and `AssistantFile` slots remain in Thread.
Each manifest entry records its exact registry path and Git blob SHA. Do not
refresh these files from the live registry or `main`.

## Released upstream blob comparison

Run `make assistant-ui-upstream-check` to compare the manifest's Git blob hashes
with the same paths at npm's latest stable `@assistant-ui/react` release tag.
The PR check fails on changed or missing blobs (including formatting-only
changes); a version bump with identical files passes. Review and update copied
sources and manifest together when intentionally adopting a released change.
The existing `bun run assistant-ui:drift-check` separately checks local copies.
The maintainer must require `assistant-ui upstream diff` in main branch rules.

The exact package baseline is `@assistant-ui/react@0.16.0`,
`@assistant-ui/ai-sdk@0.0.26`, `@assistant-ui/react-markdown@0.14.31`, and
`@assistant-ui/next@0.0.28`.

The retired trusted-local native opencode lane historically pinned the upstream
experimental adapter `@assistant-ui/react-opencode@0.2.42` and
`@opencode-ai/sdk@1.19.6`. These packages are not current dependencies.
Root overrides pin `@assistant-ui/core@0.3.46`, `@assistant-ui/store@0.3.26`,
and `@assistant-ui/tap@0.9.29`; `assistant-stream` is pinned and overridden
to one shared `0.3.65` version. The A2A and AG-UI adapters are
`@assistant-ui/react-a2a@0.2.62` and `@assistant-ui/react-ag-ui@0.1.21`.
Historical adapter upgrade evidence for `0.2.30` confirmed generated server
titles matched official thread metadata/list-item titles and restored after
reload, with zero summarize requests or native HTTP 400 responses observed.
The same-mount recovery failure and prior `0.2.29` evidence are retained in the
[issue #34 report](spikes/2026-10-opencode-local-boundary-issue-34.md).
`utils/href.ts` was refreshed from `@assistant-ui/react@0.15.44` (blob `da0010d3`, adds CSS background-image hardening); other copies remain at `0.15.40`.

The copied inventory tracks the verified manifest blobs after formatting.
Thread retains its approved app-owned content-slot patch.
The `0.15.40` refresh changed 11 of the former 19 copies (attachment.aui,
follow-up-suggestions.aui, image, markdown-text, media-player, model-selector,
reasoning.aui, surfaces, thread.aui, tool-fallback.aui, tool-group.aui) and adds
two upstream helper files the copies now import: `attachment.shared.tsx` and
`model-selector.shared.tsx` (attachment and model-selector logic moved into shared
modules; tool-group gains an active loader icon and grid layout; markdown-text
and image get additional hardening). The app's composer, tool-group and
session-control tests passed without adaptation. Earlier notes:
The `0.15.38` refresh adds a stock `Indicator` slot, customizable reasoning and
tool-group labels, and origin-aware remote media preloading. Historical native
adapter and SDK pins were unchanged at that upgrade; this does not describe
current dependencies or support.
The earlier `0.15.37` release opens default tool groups while a call requires action and adds a
descriptive model-selector accessible label; it also removes cursor styling in
the image, media player, model selector and Thread copies.
Since `0.15.33` the stock copies add stale/in-progress states and Resume/Refresh actions
to the Thread message error, treat tool results with `isError` as incomplete in the tool
fallback, and harden file-part and shallow-stable markdown handling. Resume stays hidden
because no runtime here opts into `canResume`.
The former `ComposerActionLeft` patch from
[PR #17](https://github.com/tbrandenburg/agentilogue/pull/17) is replaced by the
released `ThreadComponents.ComposerExtra` slot from
[upstream PR #9972](https://github.com/assistant-ui/assistant-ui/pull/9972).
Application/provider state remains in `AgentilogueSessionControlsSlot` and its
provider, outside the stock Thread. Without the slot, stock Thread does not add
an action-start wrapper. With it, Attach and the accessory share that wrapper;
Send, Cancel and dictation stay in the separate stock action group.

The refresh includes stock attachment state, ref-bearing collapsible,
safe-href, model-selection and isomorphic-effect helpers. Stock Thread also adds
Resume and image-file rendering; the matching markdown copy needs the stable
`memoizeMarkdownComponents` export, provided by `@assistant-ui/react-markdown@0.14.26`.

## Released source versus live registry

The immutable published release tag's registry source and definition are the
source of truth for this refresh. At inspection, both
`https://r.assistant-ui.com/thread.json` and its `/base/thread.json` variant
declared `@assistant-ui/react@^0.15.30` and **lacked `ComposerExtra`**. Neither
live JSON bundle matched the selected release tag; neither was consumed.
The release has no attached generated registry bundle. Resolve source paths
from `apps/registry/src/registry.ts` at the pinned commit, verify their Git
blobs, and use those exact released sources rather than a moving deployment.

## Capability and acceptance boundaries

Resume is stock checkpoint continuation, not a new application run mode.
At the time of the historical native-runtime verification, neither that adapter
nor the application's ACP/AI SDK setup opted into `canResume`; cancelled or
uncertain native outcomes therefore did not expose Resume. The native adapter
and guarded client have since been removed.
The upstream external-store runtime requires explicit `canResume` plus
`onResume`, and blocks continuation when the thread is disabled, running or
loading. Its Resume policy is separate from `isSendDisabled`; a future adapter
opting into checkpoints must review that policy instead of assuming a send-only
gate disables Resume.

The focused composer test parses markup rendered by the real Thread/runtime:
it checks optional/default structure, accessory order, separate Send/Cancel,
disabled sending and checkpoint opt-in. It is not a hydrated browser layout or
cross-runtime acceptance test. The coordinator's
[browser acceptance report](/docs/spikes/issue-46-47-e2e.md) records passing
narrow-viewport wrapping/focus, Attach, permissions, cancellation and cross-runtime
isolation checks; voice/dictation is not advertised by these runtimes. Repeat
that gate on later upgrades. Do not restore a copied-Thread patch if the upstream
slot layout fails it; report the narrow upstream regression.

For each listed file, the manifest records the upstream path/blob and the
formatted local digest. A digest mismatch reports the local path, expected and
actual digests, upstream provenance, and approved patches.

The welcome-suggestion condition now matches the pinned registry source: it
checks only for a new chat with an empty composer. The former local
`s.composer.canSend` guard hid suggestions when an otherwise-ready composer was
empty. Send-enabled suggestions now rely on the core runtime send policy,
including `isSendDisabled`, enforced by assistant-ui's suggestion trigger
([upstream fix #8941](https://github.com/assistant-ui/assistant-ui/pull/8941),
included in the `@assistant-ui/core@0.3.25` line and retained in `0.3.33`).

Session tabs, running-state reporting, the SessionControls provider/slot,
ModelContextBridge, model catalog/validation, and RunTarget policy are
app-owned. Keep them composed through the official `ComposerExtra` slot rather
than patching copied source on a future upgrade.

## Release upgrade procedure

1. Check the desired published assistant-ui release and peer dependency ranges;
   do not use `main` or the live registry as the source baseline.
2. Create a clean worktree, update exact package versions/overrides in a
   dedicated change, and run `bun run setup`.
3. Fetch the exact upstream commit for the explicit comparison step:
   `git fetch --no-tags https://github.com/assistant-ui/assistant-ui.git <commit>`.
   For every copied file, verify its manifest blob against
   `git ls-tree <commit> <upstream-path>` and `git hash-object` of the exact
   `git show <commit>:<upstream-path>` bytes. Compare those sources with local
   files after formatting both with the pinned Oxfmt version. Review and explain
   every functional difference; do not treat the local digest as proof of
   upstream equivalence.
4. Update the manifest's exact commit/path/blob for every verified copy. Reapply
   only reviewed local functional patches and record their rationale/provenance.
   Run `bun run assistant-ui:drift-check` to record the formatted local SHA-256.
   CI remains offline and checks this reviewed digest only.
5. Run `bun run format`, `bun run lint`, `bun run test`, `bun run typecheck`,
   and `bun run build`, then validate the app's primary chat flow before merging.
