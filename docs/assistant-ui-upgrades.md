# assistant-ui upgrade baseline

> **Retirement note (2026-12-26):** Historical native OpenCode adapter and SDK upgrade evidence below describes a retired integration ([#119](https://github.com/tbrandenburg/agentilogue/issues/119)); those packages are no longer dependencies and are not setup guidance.

Copied-source drift uses two existing gates: offline
`bun run assistant-ui:drift-check` and online `make assistant-ui-upstream-check`.
The immutable boundary is `components/assistant-ui/upstream/`: all 20 copied
registry components/helpers plus the upstream `LICENSE` are listed in
[assistant-ui-source.json](assistant-ui-source.json). The offline gate checks
the complete directory inventory (unknown and missing files fail) and computes
Git blob IDs from exact local bytes. It does not run or rewrite upstream code.
Oxfmt excludes this directory so formatting cannot silently change vendored
bytes.

The patched `components/assistant-ui/elements/thread.aui.tsx` remains outside
that boundary, alongside app-owned session controls. Its separate reviewed
formatted digest, upstream blob/path, and approved patch rationales remain in the
manifest. Thin compatibility re-exports beside Thread keep its imports and
behavior unchanged while the canonical stock sources live in the immutable
directory. `app/globals.css` is the app stylesheet, not a copied upstream
stylesheet: it combines app theme rules and registry-declared CSS snippets,
which do not have a standalone source-file blob to inventory.

The baseline is `@assistant-ui/react@0.16.0` at commit
`de4584cd326dca5c022242d576d6ef37cf5aafa9`. Each immutable file records its
release source path and exact Git blob. The package version and manifest tag
must agree; the online check also resolves the release tag to its pinned commit.
Do not refresh these files from a live registry deployment or `main`.

## Released upstream blob comparison

Run `make assistant-ui-upstream-check` to compare both the pinned release and
npm's latest stable `@assistant-ui/react` tag against every immutable and
approved-exception source blob. The check fetches tags into a temporary Git
repository, checks the pinned tag's commit identity, and fails on changed or
missing blobs. It executes no upstream code and never replaces local files.
The existing CI jobs keep the offline local-inventory/digest check and the
online upstream comparison separate.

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
Thread retains its approved app-owned content-slot and explicit-navigation
patches. The external-content patch is required because the pinned release does
not provide drop-in Thread-level `AssistantText`, `AssistantImage`, or
`AssistantFile` slots. Do not move those behaviors into upstream copies or
change them as part of source-drift maintenance.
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
source of truth for refreshes. At inspection, both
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

For immutable files, the manifest records the upstream path/blob and local
bytes must match that blob exactly. For Thread, the manifest separately records
the pinned source blob, reviewed formatted digest, and approved patch rationale.

Issue #126 removes the project-configured welcome prompt and its explicit
`ThreadPrimitive.Suggestions` rendering. assistant-ui provides the suggestion
primitives and runtime API, but the pinned Thread unconditionally renders
`ThreadPrimitive.Suggestions` for an empty thread with an empty composer. There
is no welcome-only runtime switch: configuring an empty static suggestions list
would take precedence over runtime suggestions and could suppress follow-ups.
The app therefore retains this small Thread patch and keeps the separate
`ThreadFollowupSuggestions` component, which renders runtime suggestions only
after a non-empty thread is no longer running.

The quiet-scrollbar patch also remains. The pinned Thread uses
`overflow-y-scroll`, while this app uses `overflow-y-auto` and applies the
subdued scrollbar color in `app/globals.css` on hover and focus. Thread-local
scroll state reveals the thumb for 700 ms after scrolling; CSS can preserve the
hover/focus behavior but cannot reproduce that post-scroll window without a
state/event seam. Moving only the styling to CSS would not preserve the full
behavior, so the current patch is retained rather than silently simplifying it.

Session tabs, running-state reporting, the SessionControls provider/slot,
ModelContextBridge, model catalog/validation, and RunTarget policy are
app-owned. Keep them composed through the official `ComposerExtra` slot rather
than patching copied source on a future upgrade.

## Release upgrade procedure

1. Check the desired published assistant-ui release and peer dependency ranges;
   do not use `main` or the live registry as the source baseline.
2. Create a clean worktree and update exact package versions/overrides in a
   dedicated change.
3. Fetch the exact release tag. For every immutable file, verify the upstream
   blob with `git ls-tree <tag> <upstream-path>` and install the exact bytes
   from `git show <tag>:<upstream-path>` under
   `components/assistant-ui/upstream/`. Keep Thread and app-owned files outside
   that directory. If upstream behavior does not replace an approved Thread
   patch, retain its rationale and reviewed digest.
4. Update the manifest's release tag, commit, paths, and blob IDs together.
   Run `bun run assistant-ui:drift-check`, then
   `make assistant-ui-upstream-check`. The former is offline; the latter checks
   the pinned commit and latest stable source in a temporary Git repository.
5. Run `bun run format`, `bun run lint`, `bun run test`, `bun run typecheck`,
   and `bun run build`, then validate the app's primary chat flow and relevant
   runtime lanes before merging.
