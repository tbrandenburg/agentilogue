import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { checkLocal, checkTree, formattedDigest, gitBlob } from "./assistant-ui-drift";

const makeFixture = async () => {
  const cwd = await mkdtemp(join(tmpdir(), "assistant-ui-drift-"));
  const sourcePath = "components/assistant-ui/upstream/elements/source.ts";
  const licensePath = "components/assistant-ui/upstream/LICENSE";
  const threadPath = "components/assistant-ui/elements/thread.aui.tsx";
  const source = Buffer.from('export const source = "pinned";\n');
  const license = Buffer.from("upstream license\n");
  const thread = 'export const Thread = "approved";\n';
  await mkdir(join(cwd, "components/assistant-ui/upstream/elements"), { recursive: true });
  await mkdir(join(cwd, "components/assistant-ui/elements"), { recursive: true });
  await writeFile(join(cwd, sourcePath), source);
  await writeFile(join(cwd, licensePath), license);
  await writeFile(join(cwd, threadPath), thread);
  await writeFile(
    join(cwd, "package.json"),
    JSON.stringify({ dependencies: { "@assistant-ui/react": "0.16.0" } }),
  );
  const manifest: Parameters<typeof checkLocal>[1] = {
    formatter: "oxfmt@0.68.0",
    upstream: {
      repository: "assistant-ui/assistant-ui",
      commit: "a".repeat(40),
      tag: "@assistant-ui/react@0.16.0",
    },
    files: [
      {
        path: sourcePath,
        upstreamPath: "packages/ui/source.ts",
        upstreamBlob: gitBlob(source),
      },
      {
        path: licensePath,
        upstreamPath: "LICENSE",
        upstreamBlob: gitBlob(license),
      },
    ],
    patchedFiles: [
      {
        path: threadPath,
        upstreamPath: "packages/ui/thread.aui.tsx",
        upstreamBlob: "b".repeat(40),
        formattedSha256: await formattedDigest(thread, threadPath),
        approvedPatches: [{ name: "test patch", reason: "fixture", introducedBy: "test" }],
      },
    ],
  };
  return { cwd, manifest, sourcePath };
};

describe("assistant-ui copied-source drift check", () => {
  it("uses Git's byte-exact blob identity", () => {
    assert.equal(gitBlob(Buffer.from("hello\n")), "ce013625030ba8dba906f756967f9e9ca394464a");
    assert.notEqual(gitBlob(Buffer.from("hello")), gitBlob(Buffer.from("hello\n")));
  });

  it("accepts a complete immutable inventory and its separately reviewed Thread patch", async () => {
    const fixture = await makeFixture();
    try {
      await checkLocal(fixture.cwd, fixture.manifest);
      assert.equal(fixture.manifest.files.length, 2);
      assert.equal(fixture.manifest.patchedFiles.length, 1);
    } finally {
      await rm(fixture.cwd, { recursive: true, force: true });
    }
  });

  it("rejects unknown immutable files", async () => {
    const fixture = await makeFixture();
    try {
      await writeFile(join(fixture.cwd, "components/assistant-ui/upstream/extra.ts"), "extra");
      await assert.rejects(checkLocal(fixture.cwd, fixture.manifest), /Untracked copied source/);
    } finally {
      await rm(fixture.cwd, { recursive: true, force: true });
    }
  });

  it("rejects missing and changed immutable files", async () => {
    const fixture = await makeFixture();
    try {
      await rm(join(fixture.cwd, fixture.sourcePath));
      await assert.rejects(checkLocal(fixture.cwd, fixture.manifest), /Missing copied source/);
      await writeFile(join(fixture.cwd, fixture.sourcePath), "changed\n");
      await assert.rejects(checkLocal(fixture.cwd, fixture.manifest), /Copied-source bytes differ/);
    } finally {
      await rm(fixture.cwd, { recursive: true, force: true });
    }
  });

  it("rejects a package version or release tag mismatch", async () => {
    const fixture = await makeFixture();
    try {
      await writeFile(
        join(fixture.cwd, "package.json"),
        JSON.stringify({ dependencies: { "@assistant-ui/react": "0.16.1" } }),
      );
      await assert.rejects(checkLocal(fixture.cwd, fixture.manifest), /tag does not match/);
    } finally {
      await rm(fixture.cwd, { recursive: true, force: true });
    }
  });

  it("rejects an unreviewed Thread patch", async () => {
    const fixture = await makeFixture();
    try {
      await writeFile(
        join(fixture.cwd, "components/assistant-ui/elements/thread.aui.tsx"),
        'export const Thread = "unreviewed";\n',
      );
      await assert.rejects(
        checkLocal(fixture.cwd, fixture.manifest),
        /Unexpected functional drift/,
      );
    } finally {
      await rm(fixture.cwd, { recursive: true, force: true });
    }
  });

  it("rejects upstream tree drift or missing upstream paths", () => {
    const entry = {
      path: "components/assistant-ui/upstream/source.ts",
      upstreamPath: "packages/ui/source.ts",
      upstreamBlob: "a".repeat(40),
    };
    const manifest: Parameters<typeof checkTree>[0] = {
      formatter: "oxfmt@0.68.0",
      upstream: {
        repository: "assistant-ui/assistant-ui",
        commit: "c".repeat(40),
        tag: "@assistant-ui/react@0.16.0",
      },
      files: [entry],
      patchedFiles: [],
    };
    assert.doesNotThrow(() =>
      checkTree(manifest, new Map([[entry.upstreamPath, entry.upstreamBlob]]), "pinned"),
    );
    assert.throws(() => checkTree(manifest, new Map(), "latest"), /latest upstream drift/);
  });

  it("keeps all immutable copies in the boundary and the approved Thread outside it", async () => {
    const manifest = JSON.parse(
      await readFile(new URL("../docs/assistant-ui-source.json", import.meta.url), "utf8"),
    ) as Parameters<typeof checkLocal>[1];
    assert.equal(manifest.files.length, 21);
    assert.deepEqual(
      manifest.files.map((entry) => entry.path),
      [
        "components/assistant-ui/upstream/elements/attachment-state.ts",
        "components/assistant-ui/upstream/elements/attachment.aui.tsx",
        "components/assistant-ui/upstream/elements/attachment.shared.tsx",
        "components/assistant-ui/upstream/elements/collapsible-root.tsx",
        "components/assistant-ui/upstream/elements/file.tsx",
        "components/assistant-ui/upstream/elements/follow-up-suggestions.aui.tsx",
        "components/assistant-ui/upstream/elements/image.tsx",
        "components/assistant-ui/upstream/elements/markdown-text.tsx",
        "components/assistant-ui/upstream/elements/media-player.tsx",
        "components/assistant-ui/upstream/elements/model-selector.shared.tsx",
        "components/assistant-ui/upstream/elements/model-selector.tsx",
        "components/assistant-ui/upstream/elements/reasoning.aui.tsx",
        "components/assistant-ui/upstream/elements/reasoning.tsx",
        "components/assistant-ui/upstream/elements/surfaces.tsx",
        "components/assistant-ui/upstream/elements/tool-fallback.aui.tsx",
        "components/assistant-ui/upstream/elements/tool-group.aui.tsx",
        "components/assistant-ui/upstream/elements/tooltip-icon-button.tsx",
        "components/assistant-ui/upstream/utils/href.ts",
        "components/assistant-ui/upstream/utils/model-selection.ts",
        "components/assistant-ui/upstream/utils/useIsomorphicLayoutEffect.ts",
        "components/assistant-ui/upstream/LICENSE",
      ],
    );
    assert.deepEqual(
      manifest.patchedFiles.map((entry) => [
        entry.path,
        entry.approvedPatches.map((patch) => patch.name),
      ]),
      [
        [
          "components/assistant-ui/elements/thread.aui.tsx",
          [
            "External agent content slots",
            "Quiet overflow scrollbar",
            "Remove app-rendered welcome suggestions",
          ],
        ],
      ],
    );
  });
});
