import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { ENV_ALLOWLIST, minimalEnv } from "./client";

describe("credential ownership", () => {
  it("never forwards ambient credentials to the app-server child", () => {
    process.env.OPENAI_API_KEY = "synthetic-not-a-secret";
    const env = minimalEnv("/tmp/opencode/home");
    delete process.env.OPENAI_API_KEY;
    assert.deepEqual(
      Object.keys(env)
        .filter((key) => key !== "NODE_ENV" && key !== "CODEX_HOME")
        .every((key) => (ENV_ALLOWLIST as readonly string[]).includes(key)),
      true,
    );
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.CODEX_HOME, "/tmp/opencode/home");
  });

  // A synthetic file stands in for auth.json; the helper only copies it.
  for (const [signal, code] of [
    ["SIGTERM", 143],
    ["SIGINT", 130],
  ] as const)
    it(
      `copies with private modes and removes the copy on ${signal}`,
      { timeout: 20_000 },
      async () => {
        const dir = await mkdtemp("/tmp/opencode/codex-cred-test-");
        const source = join(dir, "auth.json");
        writeFileSync(source, "synthetic");
        const child = spawn(
          "bun",
          [
            "-e",
            `const { createCredentialHome } = await import(${JSON.stringify(join(import.meta.dirname, "credential-home.ts"))});
           const c = createCredentialHome(${JSON.stringify(source)}, () => {});
           console.log(c.root); setInterval(() => {}, 1000);`,
          ],
          { stdio: ["ignore", "pipe", "inherit"] },
        );
        const [chunk] = (await once(child.stdout, "data")) as [Buffer];
        const root = chunk.toString().trim();
        assert.equal(statSync(root).mode & 0o777, 0o700);
        assert.equal(statSync(join(root, "home/auth.json")).mode & 0o777, 0o600);
        child.kill(signal);
        const [exit] = (await once(child, "exit")) as [number];
        assert.equal(exit, code);
        assert.equal(existsSync(root), false);
        assert.equal(existsSync(source), true, "the original is never touched");
      },
    );
});
