import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import formatter from "oxfmt/package.json";

type Patch = { name: string; reason: string; introducedBy: string };
type SourceFile = { path: string; upstreamPath: string; upstreamBlob: string };
type PatchedFile = SourceFile & { formattedSha256: string; approvedPatches: Patch[] };
type Manifest = {
  formatter: string;
  upstream: { repository: string; commit: string; tag: string };
  files: SourceFile[];
  patchedFiles: PatchedFile[];
};

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const manifestPath = join(root, "docs/assistant-ui-source.json");
const source = "https://github.com/assistant-ui/assistant-ui.git";
const immutableRoot = "components/assistant-ui/upstream";
const hash = /^[a-f0-9]{40}$/;
const version = /^\d+\.\d+\.\d+$/;

export const gitBlob = (bytes: Uint8Array): string =>
  createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");

export const formattedDigest = async (sourceText: string, filename: string): Promise<string> => {
  const oxfmt = await import("oxfmt");
  const result = await oxfmt.format(filename, sourceText);
  if (result.errors.length) {
    throw new Error(
      `oxfmt failed for ${filename}: ${result.errors.map((error) => error.message).join("\n")}`,
    );
  }
  return createHash("sha256").update(result.code).digest("hex");
};

const isSafeRelativePath = (path: string): boolean =>
  !path.startsWith("/") && !path.includes("\\") && !path.split("/").includes("..");

const listFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return listFiles(path);
    if (!entry.isFile()) throw new Error(`Unexpected non-regular copied source: ${path}`);
    return [path];
  });

const validateInventory = (cwd: string, manifest: Manifest): void => {
  if (manifest.upstream.repository !== "assistant-ui/assistant-ui")
    throw new Error("Unexpected assistant-ui upstream repository");
  if (!hash.test(manifest.upstream.commit)) throw new Error("Invalid pinned upstream commit");
  if (!version.test(manifest.upstream.tag.replace("@assistant-ui/react@", "")))
    throw new Error("Invalid pinned assistant-ui release tag");
  if (!manifest.files.length) throw new Error("Empty immutable source inventory");

  const expected = new Set<string>();
  for (const entry of manifest.files) {
    if (!entry.path.startsWith(`${immutableRoot}/`) || !isSafeRelativePath(entry.path))
      throw new Error(`Invalid immutable source path: ${entry.path}`);
    if (!isSafeRelativePath(entry.upstreamPath) || !entry.upstreamPath)
      throw new Error(`Invalid upstream source path: ${entry.upstreamPath}`);
    if (!hash.test(entry.upstreamBlob)) throw new Error(`Invalid upstream blob: ${entry.path}`);
    if (expected.has(entry.path)) throw new Error(`Duplicate immutable source: ${entry.path}`);
    expected.add(entry.path);
  }

  const actual = new Set(
    listFiles(join(cwd, immutableRoot)).map((path) => relative(cwd, path).split("\\").join("/")),
  );
  for (const path of expected)
    if (!actual.delete(path)) throw new Error(`Missing copied source: ${path}`);
  for (const path of actual) throw new Error(`Untracked copied source: ${path}`);

  for (const entry of manifest.files) {
    const bytes = readFileSync(join(cwd, entry.path));
    const actualBlob = gitBlob(bytes);
    if (actualBlob !== entry.upstreamBlob)
      throw new Error(
        `Copied-source bytes differ: ${entry.path} (expected ${entry.upstreamBlob}, got ${actualBlob})`,
      );
  }
};

const validatePatchedFiles = async (cwd: string, manifest: Manifest): Promise<void> => {
  if (!manifest.patchedFiles.length) throw new Error("Missing reviewed copied-source exceptions");
  const paths = new Set<string>();
  for (const entry of manifest.patchedFiles) {
    if (entry.path.startsWith(`${immutableRoot}/`) || !isSafeRelativePath(entry.path))
      throw new Error(`Patched source is inside the immutable boundary: ${entry.path}`);
    if (!isSafeRelativePath(entry.upstreamPath) || !hash.test(entry.upstreamBlob))
      throw new Error(`Invalid patched-source provenance: ${entry.path}`);
    if (paths.has(entry.path)) throw new Error(`Duplicate patched source: ${entry.path}`);
    paths.add(entry.path);
    if (
      !entry.approvedPatches.length ||
      entry.approvedPatches.some(
        (patch) => !patch.name.trim() || !patch.reason.trim() || !patch.introducedBy.trim(),
      )
    )
      throw new Error(`Patched source needs reviewed rationale and provenance: ${entry.path}`);
    const actual = await formattedDigest(readFileSync(join(cwd, entry.path), "utf8"), entry.path);
    if (actual !== entry.formattedSha256)
      throw new Error(
        [
          `Unexpected functional drift: ${entry.path}`,
          `  expected formatted SHA-256: ${entry.formattedSha256}`,
          `  actual formatted SHA-256:   ${actual}`,
          `  pinned upstream: ${manifest.upstream.repository}@${manifest.upstream.commit}:${entry.upstreamPath}`,
          `  upstream Git blob: ${entry.upstreamBlob}`,
          `  approved local patches: ${entry.approvedPatches.map((patch) => `${patch.name} (${patch.introducedBy})`).join(", ") || "none"}`,
        ].join("\n"),
      );
  }
};

export const checkLocal = async (cwd: string, manifest: Manifest): Promise<void> => {
  const pkg = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
  };
  const packageVersion = pkg.dependencies?.["@assistant-ui/react"];
  if (!packageVersion || !version.test(packageVersion))
    throw new Error("@assistant-ui/react must be pinned to an exact stable version");
  if (manifest.upstream.tag !== `@assistant-ui/react@${packageVersion}`)
    throw new Error("Pinned source tag does not match @assistant-ui/react package version");

  validateInventory(cwd, manifest);
  await validatePatchedFiles(cwd, manifest);
};

export const checkTree = (manifest: Manifest, tree: Map<string, string>, label: string): void => {
  const changed = [...manifest.files, ...manifest.patchedFiles].filter(
    (entry) => tree.get(entry.upstreamPath) !== entry.upstreamBlob,
  );
  if (!changed.length) return;
  throw new Error(
    `${label} upstream drift:\n${changed
      .map(
        (entry) =>
          `  ${entry.upstreamPath}: expected ${entry.upstreamBlob}, actual ${tree.get(entry.upstreamPath) ?? "missing"}`,
      )
      .join("\n")}`,
  );
};

const checkUpstream = (manifest: Manifest): void => {
  const latest = execFileSync(
    "npm",
    ["view", "@assistant-ui/react", "dist-tags.latest", "--registry=https://registry.npmjs.org"],
    { encoding: "utf8", timeout: 60_000 },
  ).trim();
  if (!version.test(latest)) throw new Error(`Expected a stable published release, got ${latest}`);

  const directory = mkdtempSync(join(tmpdir(), "assistant-ui-upstream-"));
  const git = (...args: string[]): string =>
    execFileSync("git", ["-C", directory, ...args], {
      encoding: "utf8",
      timeout: 90_000,
    });

  try {
    git("init", "--quiet");
    const fetchTag = (tag: string): string => {
      git("fetch", "--quiet", "--no-tags", "--depth=1", source, `refs/tags/${tag}`);
      return git("rev-parse", "FETCH_HEAD^{commit}").trim();
    };
    const tree = (commit: string): Map<string, string> =>
      new Map(
        git("ls-tree", "-r", "-z", commit)
          .split("\0")
          .filter(Boolean)
          .map((line) => {
            const tab = line.indexOf("\t");
            return [line.slice(tab + 1), line.slice(0, tab).split(" ")[2] ?? ""];
          }),
      );

    const pinned = fetchTag(manifest.upstream.tag);
    if (pinned !== manifest.upstream.commit)
      throw new Error(
        `Pinned release commit changed: expected ${manifest.upstream.commit}, got ${pinned}`,
      );
    checkTree(manifest, tree(pinned), manifest.upstream.tag);

    const latestTag = `@assistant-ui/react@${latest}`;
    const latestCommit = latestTag === manifest.upstream.tag ? pinned : fetchTag(latestTag);
    checkTree(manifest, tree(latestCommit), latestTag);
    console.log(`Pinned release and latest stable upstream blobs match (${latestTag})`);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

const run = async (): Promise<number> => {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;
  if (manifest.formatter !== `oxfmt@${formatter.version}`)
    throw new Error(`Expected ${manifest.formatter}; got oxfmt@${formatter.version}`);
  await checkLocal(root, manifest);
  console.log(
    `assistant-ui copied-source drift: ${manifest.files.length} exact upstream blobs match`,
  );
  if (process.argv.includes("--upstream")) checkUpstream(manifest);
  return 0;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await run();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
